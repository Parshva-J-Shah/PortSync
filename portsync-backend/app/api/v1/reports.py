"""CSV operational reporting export endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response

from app.intelligence.reports import REPORT_DATASETS, ReportDataset
from app.schemas.common import CamelModel, SimSource

router = APIRouter(prefix="/reports", tags=["Reports"])


class ReportCatalogItem(CamelModel):
    dataset: str
    url: str
    content_type: str = "text/csv"


class ReportCatalogResponse(CamelModel):
    datasets: list[ReportCatalogItem]
    source: SimSource = "SIMULATED"


@router.get(
    "",
    response_model=ReportCatalogResponse,
    summary="List available simulated CSV export datasets",
)
async def list_reports() -> ReportCatalogResponse:
    return ReportCatalogResponse(
        datasets=[
            ReportCatalogItem(
                dataset=ds,
                url=f"/api/v1/reports/{ds}.csv",
            )
            for ds in REPORT_DATASETS
        ]
    )


@router.get(
    "/{dataset}.csv",
    summary="Download operational report as RFC-4180 CSV",
)
async def download_report_csv(dataset: str, request: Request) -> Response:
    if dataset not in REPORT_DATASETS:
        valid = ", ".join(REPORT_DATASETS)
        raise HTTPException(
            status_code=404,
            detail=f"Unknown report dataset '{dataset}'. Valid datasets: {valid}.",
        )
    typed_ds: ReportDataset = dataset  # type: ignore[assignment]
    csv_body = await request.app.state.runtime.export_report_csv(typed_ds)
    return Response(
        content=csv_body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="portsync-{dataset}.csv"',
            "X-PortSync-Source": "SIMULATED",
        },
    )
