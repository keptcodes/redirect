-- The only table the redirect service writes to: one daily count per code.
CREATE TABLE scans_daily (
  code_id TEXT NOT NULL,
  day TEXT NOT NULL,             -- YYYY-MM-DD (UTC)
  country TEXT NOT NULL,         -- two-letter code or XX
  device TEXT NOT NULL,          -- ios | android | desktop | other
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (code_id, day, country, device)
);
