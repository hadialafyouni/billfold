-- Migration 0002 added invoice_counters for atomic per-tenant invoice
-- numbering, but created it EMPTY. For a tenant that already had invoices
-- (INV-0001, INV-0002, INV-0003, ...) before that migration ran, the
-- counter would start fresh at 1 on its first use -- and the very next
-- invoice created would collide with the tenant's own existing INV-0001.
-- The uniq_tenant_number unique key (migration 0001) correctly rejects
-- that duplicate at the database level, which means the practical effect
-- for every existing tenant was: invoice creation starts failing outright
-- the first time it's attempted after migrating, not a silent duplicate.
--
-- Backfill each tenant's counter from the highest numeric suffix already
-- in use, so the next invoice continues the existing sequence instead of
-- restarting it. The REGEXP filter only matches the exact 'INV-####'
-- format this app has ever generated, so it can't misparse a differently
-- formatted number into a bogus "max". A tenant with no existing invoices
-- needs no row here: nextInvoiceNumber's own
-- `INSERT ... ON DUPLICATE KEY UPDATE` already starts a fresh counter at 1
-- the first time it's called for a tenant with no counter row (verified
-- empirically when that function was first written).
--
-- next_number's existing convention (set by nextInvoiceNumber, not
-- renamed here) is "the last number actually issued", not "the next one
-- to hand out" -- CAST(... AS UNSIGNED) of the existing max matches that
-- convention exactly, so the very next call correctly returns max + 1.
INSERT INTO invoice_counters (tenant_id, next_number)
SELECT tenant_id, MAX(CAST(SUBSTRING(number, 5) AS UNSIGNED))
FROM invoices
WHERE number REGEXP '^INV-[0-9]+$'
GROUP BY tenant_id
ON DUPLICATE KEY UPDATE next_number = GREATEST(invoice_counters.next_number, VALUES(next_number));
