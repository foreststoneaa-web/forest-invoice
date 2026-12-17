"""Pydantic models describing what the receipt reader returns.

Every field that is not literally printed on the receipt must be "" (empty):
the API allows at most 16 nullable/union-typed fields per schema, so plain
strings are used and the service layer treats "" as missing. The schema is
converted to a strict JSON schema for Claude's structured outputs.
"""
from __future__ import annotations

from typing import Any, List

from pydantic import BaseModel, Field, model_validator


class _NullToEmpty(BaseModel):
    """Accept null for text fields (older fixtures, lenient models) and store ""."""

    @model_validator(mode="before")
    @classmethod
    def _nulls(cls, data: Any) -> Any:
        if isinstance(data, dict):
            return {k: ("" if v is None and k not in ("items", "unclear_points", "is_receipt", "is_product") else v) for k, v in data.items()}
        return data


class ExtractedItem(_NullToEmpty):
    description: str = Field(description="Product line text exactly as printed on the receipt (original language, keep abbreviations).")
    description_en: str = Field(default="",
        description="English rendering of the printed description. If the printed text is already English, repeat it. If you cannot translate it reliably, "".",
    )
    quantity: str = Field(default="", description="Quantity exactly as printed (e.g. '2', '1.5'). "" if the receipt does not show a quantity for this line.")
    unit: str = Field(default="", description="Unit as printed (e.g. 'pcs', 'kg', 'lb'). "" if not printed.")
    unit_price: str = Field(default="", description="Unit price exactly as printed. "" if not printed.")
    amount: str = Field(default="", description="Line total exactly as printed. "" if not printed.")
    is_product: bool = Field(description="true for merchandise lines; false for tax, bag fee, discount, deposit, subtotal, tip and other non-product lines.")
    notes: str = Field(default="", description="Anything uncertain about this line (e.g. 'last digit blurred').")


class ExtractedReceipt(_NullToEmpty):
    is_receipt: bool = Field(description="false if the image is not a purchase receipt / invoice / order confirmation.")
    language: str = Field(default="", description="Main language of the printed text, ISO 639-1 (en, th, zh...).")
    store_name: str = Field(default="", description="Store / seller name exactly as printed.")
    store_address: str = Field(default="", description="Store address as printed.")
    country: str = Field(default="", description="ISO 3166-1 alpha-2 of the store, only when the receipt itself shows it (address, phone country code, currency symbol is NOT enough). Otherwise "".")
    purchase_date: str = Field(default="", description="Purchase date in YYYY-MM-DD only when the printed date is unambiguous. Otherwise "" and put the printed text in purchase_date_raw.")
    purchase_date_raw: str = Field(default="", description="Date/time text exactly as printed.")
    currency: str = Field(default="", description="ISO 4217 code only when the receipt states it or uses an unambiguous symbol (e.g. '฿' -> THB, '¥' alone is ambiguous -> "", '$' alone is ambiguous -> "" unless the receipt shows US address/state tax).")
    receipt_number: str = Field(default="", description="Receipt / invoice / order number as printed.")
    subtotal: str = Field(default="")
    tax: str = Field(default="")
    total: str = Field(default="", description="Grand total as printed.")
    payment_method: str = Field(default="")
    items: List[ExtractedItem] = Field(default_factory=list)
    unclear_points: List[str] = Field(default_factory=list, description="Everything you could not read or confirm, in short English sentences. Empty list if nothing.")


def strict_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Convert a Pydantic schema into the strict form structured outputs expect:
    additionalProperties=false and every property required."""
    schema = model.model_json_schema()

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            node.pop("default", None)
            node.pop("title", None)
            if node.get("type") == "object" and "properties" in node:
                node["additionalProperties"] = False
                node["required"] = list(node["properties"].keys())
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(schema)
    return schema
