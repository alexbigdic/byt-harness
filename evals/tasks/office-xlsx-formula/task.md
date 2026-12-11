Create `calc.xlsx` with `write_xlsx`.

Sheet `Calc` must contain:
- header row: `Item`, `Qty`, `Price`, `Total`
- `Widget`, `2`, `5`, and a formula cell `B2*C2` with cached value `10`
- `Gadget`, `1`, `7`, and a formula cell `B3*C3` with cached value `7`

Use the explicit formula cell object (`{formula, value}`). Strings that look like formulas must remain literal.
