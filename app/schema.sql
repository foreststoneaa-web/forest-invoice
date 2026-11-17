PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS shipments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    title TEXT,
    origin_country TEXT NOT NULL,
    destination_country TEXT NOT NULL DEFAULT 'JP',
    status TEXT NOT NULL DEFAULT 'open',            -- open | shipped | closed
    shipping_method TEXT NOT NULL DEFAULT 'Door-to-Door',
    incoterm TEXT,                                   -- NULL until confirmed for this shipment
    incoterm_confirmed INTEGER NOT NULL DEFAULT 0,
    duties_paid_by TEXT NOT NULL DEFAULT 'importer', -- importer (Japan side) by company rule
    carrier TEXT,
    tracking_no TEXT,
    ship_date TEXT,
    invoice_no TEXT,
    invoice_date TEXT,
    exporter_name TEXT,
    exporter_address TEXT,
    exporter_contact TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    country TEXT,
    address TEXT,
    phone TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(normalized_name, country)
);

CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    store_name_raw TEXT,
    purchase_date TEXT,
    purchase_date_raw TEXT,
    currency TEXT,
    receipt_number TEXT,
    subtotal TEXT,
    tax TEXT,
    total TEXT,
    status TEXT NOT NULL DEFAULT 'uploaded',        -- uploaded | extracting | extracted | confirmed | failed
    extraction_json TEXT,
    extraction_model TEXT,
    extraction_error TEXT,
    extracted_at TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS receipt_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL UNIQUE,
    mime TEXT NOT NULL,
    original_filename TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS line_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL DEFAULT 0,
    description_raw TEXT NOT NULL,
    description_en TEXT,
    qty TEXT,
    unit TEXT,
    unit_price TEXT,
    amount TEXT,
    hs_code TEXT,
    origin_country TEXT,
    package_no INTEGER,
    include_in_invoice INTEGER NOT NULL DEFAULT 1,
    confirmed INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    receipt_id INTEGER REFERENCES receipts(id) ON DELETE CASCADE,
    line_item_id INTEGER REFERENCES line_items(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS packages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    package_no INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'Carton',
    length_cm TEXT,
    width_cm TEXT,
    height_cm TEXT,
    gross_weight_kg TEXT,
    net_weight_kg TEXT,
    notes TEXT,
    UNIQUE(shipment_id, package_no)
);

CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL,                          -- commercial_invoice | packing_list | excel
    version INTEGER NOT NULL,
    paper TEXT,                                      -- A4 | Letter | NULL for excel
    path TEXT NOT NULL,
    is_draft INTEGER NOT NULL DEFAULT 0,
    item_count INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(shipment_id, doc_type, version)
);

CREATE INDEX IF NOT EXISTS idx_receipts_shipment ON receipts(shipment_id);
CREATE INDEX IF NOT EXISTS idx_items_receipt ON line_items(receipt_id);
CREATE INDEX IF NOT EXISTS idx_issues_shipment ON issues(shipment_id, resolved);
