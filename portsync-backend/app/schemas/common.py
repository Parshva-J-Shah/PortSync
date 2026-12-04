"""Shared schema base classes, camelCase aliasing, and standard envelopes."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

SimSource = Literal["SIMULATED"]


class CamelModel(BaseModel):
    """Base Pydantic v2 model accepting snake_case or camelCase and serializing to camelCase."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        serialize_by_alias=True,
    )


class ErrorDetail(CamelModel):
    code: str
    message: str


class ErrorResponse(CamelModel):
    error: ErrorDetail
