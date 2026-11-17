"""Pydantic models describing what the receipt reader returns.

Every field that is not literally printed on the receipt must be null. The
schema is converted to a strict JSON schema for Claude's structured outputs.
"""
from __future__ import annotations

from typing import Any, List, Optional

from pydantic import BaseModel, Field


class ExtractedItem(BaseModel):
    description: str = Field(description="Product line text exactly as printed on the receipt (original language, keep abbreviations).")
    description_en: Optional[str] = Field(
        default=None,
        description="English rendering of the printed description. If the printed text is already English, repeat it. If you cannot translate it reliably, null.",
    )
    quantity: Optional[str] = Field(default=None, description="Quantity exactly as printed (e.g. '2', '1.5'). null if the receipt does not show a quantity for this line.")
    unit: Optional[str] = Field(default=None, description="Unit as printed (e.g. 'pcs', 'kg', 'lb'). null if not printed.")
    unit_price: Optional[str] = Field(default=None, description="Unit price exactly as printed. null if not printed.")
    amount: Optional[str] = Field(default=None, description="Line total exactly as printed. null if not printed.")
    is_product: bool = Field(description="true for merchandise lines; false for tax, bag fee, discount, deposit, subtotal, tip and other non-product lines.")
    notes: Optional[str] = Field(default=None, description="Anything uncertain about this line (e.g. 'last digit blurred').")


class ExtractedReceipt(BaseModel):
    is_receipt: bool = Field(description="false if the image is not a purchase receipt / invoice / order confirmation.")
    language: Optional[str] = Field(default=None, description="Main language of the printed text, ISO 639-1 (en, th, zh...).")
    store_name: Optional[str] = Field(default=None, description="Store / seller name exactly as printed.")
    store_address: Optional[str] = Field(default=None, description="Store address as printed.")
    country: Optional[str] = Field(default=None, description="ISO 3166-1 alpha-2 of the store, only when the receipt itself shows it (address, phone country code, currency symbol is NOT enough). Otherwise null.")
    purchase_date: Optional[str] = Field(default=None, description="Purchase date in YYYY-MM-DD only when the printed date is unambiguous. Otherwise null and put the printed text in purchase_date_raw.")
    purchase_date_raw: Optional[str] = Field(default=None, description="Date/time text exactly as printed.")
    currency: Optional[str] = Field(default=None, description="ISO 4217 code only when the receipt states it or uses an unambiguous symbol (e.g. '฿' -> THB, '¥' alone is ambiguous -> null, '$' alone is ambiguous -> null unless the receipt shows US address/state tax).")
    receipt_number: Optional[str] = Field(default=None, description="Receipt / invoice / order number as printed.")
    subtotal: Optional[str] = Field(default=None)
    tax: Optional[str] = Field(default=None)
    total: Optional[str] = Field(default=None, description="Grand total as printed.")
    payment_method: Optional[str] = Field(default=None)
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
