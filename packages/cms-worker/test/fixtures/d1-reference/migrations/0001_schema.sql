-- Fixture de contrato (paso 0): esquema ANONIMIZADO y mínimo que imita la forma de un sitio D1 real
-- (productos con papelera y vencimientos, imágenes en R2, categorías en árbol, FTS mantenida a mano,
-- settings clave-valor JSON). Sin datos. Lo usan los tests de A y B vía applyD1Migrations.
-- Fechas en epoch ms. No tocar sin coordinar (ver docs/diseno-d1.md, "Contrato congelado").

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0,
  original_price INTEGER,
  in_stock INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  attributes TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  expires_at INTEGER,
  deleted_at INTEGER,
  deleted_reason TEXT CHECK (deleted_reason IS NULL OR deleted_reason IN ('manual', 'expired'))
);

CREATE INDEX idx_products_feed ON products (priority DESC, published_at DESC, id DESC)
  WHERE hidden = 0 AND deleted_at IS NULL;
CREATE INDEX idx_products_expires ON products (expires_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_products_trash ON products (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE product_images (
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  url TEXT NOT NULL,
  r2_key TEXT,
  PRIMARY KEY (product_id, position)
);

CREATE INDEX idx_product_images_r2 ON product_images (r2_key) WHERE r2_key IS NOT NULL;

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  parent_id INTEGER REFERENCES categories (id),
  position INTEGER NOT NULL DEFAULT 0,
  is_filter INTEGER NOT NULL DEFAULT 0,
  in_menu INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_categories_parent ON categories (parent_id);

CREATE TABLE product_categories (
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, category_id)
);

CREATE INDEX idx_product_categories_category ON product_categories (category_id);

CREATE VIRTUAL TABLE products_fts USING fts5 (
  product_id UNINDEXED,
  name,
  description,
  taxonomy,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

CREATE TABLE site_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
