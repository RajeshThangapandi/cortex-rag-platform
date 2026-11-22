import json
import logging
import time
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np
import pandas as pd

from app.core.config import settings
from app.core.observability import observability
from app.schemas.csv_analyst import (
    ColumnProfile,
    CSVProfileRequest,
    CSVProfileResponse,
    CSVQueryRequest,
    CSVQueryResponse,
    NumericColumnStats,
    RechartsChartSpec,
)
from app.services.chat_service import chat_service, estimate_tokens

logger = logging.getLogger(__name__)


def _safe_float(val: Any) -> float:
    try:
        f = float(val)
        if np.isnan(f) or np.isinf(f):
            return 0.0
        return round(f, 4)
    except Exception:
        return 0.0


def _clean_record_value(val: Any) -> Any:
    if pd.isna(val):
        return None
    if isinstance(val, (np.integer, int)):
        return int(val)
    if isinstance(val, (np.floating, float)):
        return _safe_float(val)
    return str(val)


class CSVService:
    """Module 6: Safe Pandas CSV Analyst with Recharts Chart Generation & Natural Language Q&A.
    Strictly uses predefined, deterministic Pandas operations. Never executes LLM-generated code.
    """

    def _load_dataframe(self, file_path: str) -> pd.DataFrame:
        resolved = Path(file_path).resolve()
        if not resolved.exists() or not resolved.is_file():
            raise FileNotFoundError(f"CSV file not found at path: {file_path}")
        try:
            df = pd.read_csv(resolved)
        except UnicodeDecodeError:
            df = pd.read_csv(resolved, encoding="latin-1")
        if df.empty or len(df.columns) == 0:
            raise ValueError("Uploaded CSV file contains no rows or columns.")
        return df

    def _infer_column_kind(
        self, series: pd.Series
    ) -> Literal["numeric", "categorical", "datetime", "boolean"]:
        if pd.api.types.is_bool_dtype(series):
            return "boolean"
        if pd.api.types.is_numeric_dtype(series):
            return "numeric"
        if pd.api.types.is_datetime64_any_dtype(series):
            return "datetime"
        return "categorical"

    def _build_columns_profile(self, df: pd.DataFrame) -> List[ColumnProfile]:
        total_rows = len(df)
        profiles: List[ColumnProfile] = []

        for col in df.columns:
            series = df[col]
            kind = self._infer_column_kind(series)
            missing_cnt = int(series.isna().sum())
            non_null_cnt = int(total_rows - missing_cnt)
            missing_pct = (
                round((missing_cnt / total_rows) * 100.0, 2) if total_rows > 0 else 0.0
            )
            unique_cnt = int(series.nunique(dropna=True))
            samples = [
                _clean_record_value(v) for v in series.dropna().head(4).tolist()
            ]

            num_stats: Optional[NumericColumnStats] = None
            top_vals: Optional[List[Dict[str, Any]]] = None

            if kind == "numeric":
                clean_num = pd.to_numeric(series, errors="coerce").dropna()
                if len(clean_num) > 0:
                    num_stats = NumericColumnStats(
                        mean=_safe_float(clean_num.mean()),
                        median=_safe_float(clean_num.median()),
                        std=_safe_float(clean_num.std(ddof=0)),
                        min=_safe_float(clean_num.min()),
                        max=_safe_float(clean_num.max()),
                        q25=_safe_float(clean_num.quantile(0.25)),
                        q75=_safe_float(clean_num.quantile(0.75)),
                        sum=_safe_float(clean_num.sum()),
                    )
            else:
                vc = series.dropna().astype(str).value_counts().head(6)
                top_vals = [
                    {"value": str(idx), "count": int(cnt)}
                    for idx, cnt in vc.items()
                ]

            profiles.append(
                ColumnProfile(
                    name=str(col),
                    dtype=str(series.dtype),
                    inferred_kind=kind,
                    non_null_count=non_null_cnt,
                    missing_count=missing_cnt,
                    missing_pct=missing_pct,
                    unique_count=unique_cnt,
                    sample_values=samples,
                    numeric_stats=num_stats,
                    top_values=top_vals,
                )
            )

        return profiles

    def _compute_top_correlations(self, df: pd.DataFrame) -> List[Dict[str, Any]]:
        num_df = df.select_dtypes(include=["number"])
        if len(num_df.columns) < 2:
            return []
        corr_matrix = num_df.corr(numeric_only=True)
        pairs: List[Dict[str, Any]] = []
        cols = list(corr_matrix.columns)
        for i in range(len(cols)):
            for j in range(i + 1, len(cols)):
                val = corr_matrix.iloc[i, j]
                if not pd.isna(val):
                    pairs.append(
                        {
                            "column_a": str(cols[i]),
                            "column_b": str(cols[j]),
                            "correlation": round(float(val), 4),
                        }
                    )
        pairs.sort(key=lambda x: abs(x["correlation"]), reverse=True)
        return pairs[:8]

    def _build_default_charts(
        self, df: pd.DataFrame, profiles: List[ColumnProfile]
    ) -> List[RechartsChartSpec]:
        charts: List[RechartsChartSpec] = []
        cat_cols = [p.name for p in profiles if p.inferred_kind == "categorical" and 1 < p.unique_count <= 25]
        num_cols = [p.name for p in profiles if p.inferred_kind == "numeric"]

        # Chart 1: Grouped Bar Chart (Categorical x Numeric Sum/Mean)
        if cat_cols and num_cols:
            cat_col = cat_cols[0]
            target_nums = num_cols[:2]
            grouped = (
                df.groupby(cat_col, dropna=True)[target_nums]
                .sum(numeric_only=True)
                .reset_index()
                .head(12)
            )
            chart_data = [
                {
                    str(cat_col): str(row[cat_col]),
                    **{nc: _safe_float(row[nc]) for nc in target_nums},
                }
                for _, row in grouped.iterrows()
            ]
            charts.append(
                RechartsChartSpec(
                    chart_id="chart-grouped-bar",
                    title=f"{', '.join(target_nums)} by {cat_col}",
                    description=f"Aggregated total of {', '.join(target_nums)} grouped by {cat_col}.",
                    chart_type="bar",
                    x_key=str(cat_col),
                    y_keys=[str(nc) for nc in target_nums],
                    data=chart_data,
                )
            )

        # Chart 2: Categorical Distribution Pie Chart
        if cat_cols:
            cat_col = cat_cols[0]
            vc = df[cat_col].dropna().astype(str).value_counts().head(8)
            pie_data = [
                {"category": str(label), "count": int(cnt)}
                for label, cnt in vc.items()
            ]
            charts.append(
                RechartsChartSpec(
                    chart_id="chart-category-pie",
                    title=f"Record Distribution by {cat_col}",
                    description=f"Frequency count of records across top {cat_col} values.",
                    chart_type="pie",
                    x_key="category",
                    y_keys=["count"],
                    data=pie_data,
                )
            )

        # Chart 3: Numeric Trend / Row Series Line Chart
        if num_cols:
            label_col = str(df.columns[0])
            y_targets = num_cols[:2]
            subset = df.head(20)
            line_data = []
            for idx, row in subset.iterrows():
                entry: Dict[str, Any] = {
                    "index_label": str(_clean_record_value(row[label_col]) or f"Row {idx + 1}")
                }
                for yc in y_targets:
                    entry[str(yc)] = _safe_float(row[yc])
                line_data.append(entry)

            charts.append(
                RechartsChartSpec(
                    chart_id="chart-numeric-trend",
                    title=f"Metric Comparison: {', '.join(y_targets)}",
                    description="Row-level progression of primary numeric metrics.",
                    chart_type="line",
                    x_key="index_label",
                    y_keys=[str(yc) for yc in y_targets],
                    data=line_data,
                )
            )

        return charts

    def _build_key_insights(
        self,
        df: pd.DataFrame,
        profiles: List[ColumnProfile],
        missing_cells: int,
        missing_pct: float,
    ) -> List[str]:
        insights: List[str] = [
            f"Dataset contains {len(df):,} rows across {len(df.columns)} columns."
        ]
        if missing_cells > 0:
            cols_with_na = [
                f"{p.name} ({p.missing_count} missing, {p.missing_pct}%)"
                for p in profiles
                if p.missing_count > 0
            ]
            insights.append(
                f"Detected {missing_cells:,} missing values ({missing_pct}% of all cells) in: {', '.join(cols_with_na[:4])}."
            )
        else:
            insights.append("Dataset has 100% completeness with 0 missing values.")

        for p in profiles:
            if p.inferred_kind == "numeric" and p.numeric_stats is not None:
                insights.append(
                    f"Numeric column '{p.name}' ranges from {p.numeric_stats.min:,.2f} to {p.numeric_stats.max:,.2f} "
                    f"(mean: {p.numeric_stats.mean:,.2f}, total sum: {p.numeric_stats.sum:,.2f})."
                )
        return insights[:6]

    async def profile_csv(self, request: CSVProfileRequest) -> CSVProfileResponse:
        """Reads a CSV file with Pandas and returns schema, missing values, stats, and Recharts specs."""
        start_time = time.perf_counter()
        df = self._load_dataframe(request.file_path)

        row_count, col_count = df.shape
        duplicate_rows = int(df.duplicated().sum())
        total_cells = max(1, row_count * col_count)
        total_missing = int(df.isna().sum().sum())
        missing_pct = round((total_missing / total_cells) * 100.0, 2)
        memory_kb = round(float(df.memory_usage(deep=True).sum()) / 1024.0, 2)

        profiles = self._build_columns_profile(df)
        correlations = self._compute_top_correlations(df)
        charts = self._build_default_charts(df, profiles)
        insights = self._build_key_insights(df, profiles, total_missing, missing_pct)

        sample_rows: List[Dict[str, Any]] = []
        for _, row in df.head(15).iterrows():
            sample_rows.append(
                {str(col): _clean_record_value(row[col]) for col in df.columns}
            )

        latency_ms = int((time.perf_counter() - start_time) * 1000)
        trace_id = observability.record_span(
            name="csv_dataset_profile",
            span_type="csv_analysis",
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            input_data={
                "document_id": request.document_id,
                "filename": request.original_filename,
            },
            output_data={
                "row_count": row_count,
                "column_count": col_count,
                "charts_generated": len(charts),
            },
            latency_ms=latency_ms,
        )

        return CSVProfileResponse(
            document_id=request.document_id,
            filename=request.original_filename,
            row_count=int(row_count),
            column_count=int(col_count),
            duplicate_rows=duplicate_rows,
            total_missing_cells=total_missing,
            missing_percentage=missing_pct,
            memory_kb=memory_kb,
            columns=profiles,
            correlations=correlations,
            sample_rows=sample_rows,
            charts=charts,
            key_insights=insights,
            latency_ms=latency_ms,
            trace_id=trace_id,
        )

    async def query_csv(self, request: CSVQueryRequest) -> CSVQueryResponse:
        """Answers a natural-language question about a CSV dataset using safe predefined Pandas aggregations."""
        start_time = time.perf_counter()
        profile = await self.profile_csv(
            CSVProfileRequest(
                document_id=request.document_id,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                file_path=request.file_path,
                original_filename=request.original_filename,
            )
        )
        df = self._load_dataframe(request.file_path)

        # Compute safe grouped summaries for categorical x numeric columns
        cat_cols = [
            c.name for c in profile.columns if c.inferred_kind == "categorical" and c.unique_count <= 25
        ]
        num_cols = [
            c.name for c in profile.columns if c.inferred_kind == "numeric"
        ]

        grouped_tables: Dict[str, Any] = {}
        for cat in cat_cols[:2]:
            if num_cols:
                grp = (
                    df.groupby(cat, dropna=True)[num_cols[:3]]
                    .agg(["count", "mean", "sum", "min", "max"])
                    .reset_index()
                    .head(10)
                )
                # Flatten multi-index columns cleanly
                flat_rows = []
                for _, r in grp.iterrows():
                    item: Dict[str, Any] = {str(cat): str(r[cat].iloc[0] if isinstance(r[cat], pd.Series) else r[cat])}
                    for nc in num_cols[:3]:
                        item[f"{nc}_sum"] = _safe_float(r[(nc, "sum")])
                        item[f"{nc}_mean"] = _safe_float(r[(nc, "mean")])
                        item[f"{nc}_max"] = _safe_float(r[(nc, "max")])
                    flat_rows.append(item)
                grouped_tables[f"by_{cat}"] = flat_rows

        supporting_stats = {
            "row_count": profile.row_count,
            "column_count": profile.column_count,
            "missing_cells": profile.total_missing_cells,
            "key_insights": profile.key_insights,
            "numeric_columns": {
                c.name: c.numeric_stats.model_dump()
                for c in profile.columns
                if c.numeric_stats is not None
            },
            "grouped_summaries": grouped_tables,
        }

        model_name = settings.OPENAI_CHAT_MODEL
        selected_chart = profile.charts[0] if profile.charts else None

        prompt_context = json.dumps(supporting_stats, indent=2)
        try:
            client = chat_service.get_client()
            completion = await client.chat.completions.create(
                model=model_name,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "You are Nexus AI's Data Scientist. Answer the user's question about the CSV dataset "
                            "using ONLY the exact Pandas statistical summaries provided below. "
                            "Format key metrics in clear Markdown tables or bullet points."
                        ),
                    },
                    {
                        "role": "user",
                        "content": (
                            f"Dataset: {request.original_filename}\n"
                            f"Question: {request.question}\n\n"
                            f"Verified Pandas Statistics:\n{prompt_context}"
                        ),
                    },
                ],
                temperature=0.1,
            )
            answer_text = (completion.choices[0].message.content or "").strip()
            usage_obj = completion.usage
            usage_dict = {
                "prompt_tokens": usage_obj.prompt_tokens
                if usage_obj
                else estimate_tokens(prompt_context + request.question, model_name),
                "completion_tokens": usage_obj.completion_tokens
                if usage_obj
                else estimate_tokens(answer_text, model_name),
                "total_tokens": usage_obj.total_tokens if usage_obj else 0,
            }
            if usage_dict["total_tokens"] == 0:
                usage_dict["total_tokens"] = (
                    usage_dict["prompt_tokens"] + usage_dict["completion_tokens"]
                )
        except Exception as exc:
            logger.warning("CSV Q&A LLM fallback used: %s", exc)
            answer_text = (
                f"### Dataset Summary for `{request.original_filename}`\n\n"
                + "\n".join(f"- {ins}" for ins in profile.key_insights)
            )
            usage_dict = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}

        latency_ms = int((time.perf_counter() - start_time) * 1000)
        trace_id = observability.record_generation(
            name="csv_natural_language_qa",
            model=model_name,
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            prompt_preview=request.question,
            completion_preview=answer_text,
            token_usage=usage_dict,
            latency_ms=latency_ms,
            metadata={"document_id": request.document_id, "filename": request.original_filename},
        )

        return CSVQueryResponse(
            document_id=request.document_id,
            filename=request.original_filename,
            question=request.question,
            answer=answer_text,
            supporting_statistics=supporting_stats,
            chart=selected_chart,
            model=model_name,
            token_usage=usage_dict,
            latency_ms=latency_ms,
            trace_id=trace_id,
        )


csv_service = CSVService()
