Reconcile the order and refund CSVs into `revenue.json`.

Rules:
- Deduplicate orders by `order_id`, keeping the first occurrence.
- Gross revenue includes only orders with status `paid`; ignore refunded and cancelled orders.
- Refund rows apply only to orders included as paid. Ignore refunds for excluded orders.
- Region net = paid gross in that region minus refunds for those orders.
- Output exactly:
  - `total` (number, net across all regions)
  - `regions` (object of region name to net number, omit zero-net regions)

Use the CSV values as dollars. Do not hard-code the totals.
