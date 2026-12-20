# CFO business-performance dashboard

This project has two parts:
- a Python pipeline that reads the supplied CSVs, checks them and writes small pre-aggregated JSON files;
- a one-page React dashboard that reads those files.

If any data-quality check fails, the pipeline stops and the dashboard is not updated. The dashboard checks the files again in the browser and shows no figures if anything does not reconcile.

## Runtimes

| Tool | Version used |
|---|---|
| Python | 3.9.5 (any 3.9+ should work) |
| Node.js | 26.15.1 (Node 18+ should work) |
| npm | 11.21.3 |

## Quick start

1. **Put the CSVs in `data/`** (`data/FactTable.csv`, `data/Budget.csv`, …). To use another folder, pass `--data-dir <path>` or set `IMC_DATA_DIR`.

2. **Run the pipeline** (from the repo root):

   ```bash
   python -m venv .venv
   # Windows:      .venv\Scripts\activate
   # macOS/Linux:  source .venv/bin/activate
   pip install -r requirements.txt
   python -m etl            # add -v to log every check, not only warnings and failures
   ```

   Output: `dashboard/public/data/*.json` for the dashboard, a star-schema warehouse in `output/warehouse/`, plus an audit trail in `output/audit/`. The exit code is non-zero if any blocking check fails.

3. **Start the dashboard:**

   ```bash
   cd dashboard
   npm install
   npm run dev              # open http://localhost:5173
   ```

4. **Tests (optional):** run `pytest` in the repo root and `npm test` in `dashboard/`.

## Pipeline design

The code in `etl/` has one module per step, and each step ends with a data-quality gate.

| Step | Module | What it does |
|---|---|---|
| 1. Extract | `extract.py` | Reads each CSV as text. Only `\N` counts as missing, and IDs stay IDs. Rejects rows with the wrong number of fields. Checks columns against the contract in `config.py`. Records each file's SHA-256 and row count. Takes the **input control totals** from the raw text before any cleaning. |
| 2. Validate | `validate.py` | Converts types. Removes duplicate keys (see below). Proves the rules that Transform relies on: referential integrity, `Sales = Cost + Margin` on every line, `MonthlyRegionKey = Region_YYYYMM`, the fact row types, AR ageing agreeing with the AR summary, a contiguous calendar, and a budget row for every region and month. Warns about open order lines that look unreliable (see *Open order book* below). |
| 3. Transform | `transform.py` | Builds the aggregates. Every join goes through `safe_join`, which first checks the lookup key is unique, then checks that the join added or lost no rows and changed no measure total. Budget is joined only after sales are aggregated to region × month, so it can never be repeated across sales lines. |
| 4. Warehouse | `warehouse.py` | Models the validated tables as a star schema (see *Data warehouse* below) and writes it to SQLite and CSV. Checks primary keys, foreign keys and that every fact reconciles to the input control totals. |
| 5. Load | `load.py` | Writes compact columnar JSON. Re-reads every file and **reconciles each measure to the input control totals**, allowing for nothing beyond the worst-case rounding error. Writes `manifest.json` with checksums and control totals. Files are written to a staging folder and only swapped in when every check has passed. |

`pipeline.py` runs the 5 steps in order. If a step fails, the run stops, `output/audit/dq_report.json` and `dq_checks.csv` record why, no warehouse is written, and the dashboard's data folder keeps the last good data.

### Duplicate keys

Every lookup key is checked for uniqueness before it is used in a join. Duplicates are resolved only by rules that lose no information, and each dropped row is written to `output/audit/dedupe_log.csv`:

| Table | Problem found | Resolution |
|---|---|---|
| `AccountGroupMaster` | 27 rows but only 3 keys (each row repeated 9 times) | Exact duplicate rows dropped |
| `InventoryBalances` | 12 product names appear twice: once with data, once completely empty | Empty copy dropped |

Any other duplicate key, where two rows share a key but carry different data, is a **blocking failure**: the pipeline will not guess which row is right. The tests prove this.

### Data-quality checks

- **Pipeline:** about 360 checks across extract, validate, transform, warehouse and load. The full list is in `output/audit/dq_checks.csv`. A failed check stops the run before anything is published.
- **Browser** (`dashboard/src/data/integrity.js`): before rendering, the dashboard checks the SHA-256 and row count of every file. It re-adds every measure column and compares the result with both the manifest total and the **input total from the raw CSVs**. Any mismatch shows a "Dashboard blocked" screen instead of figures.
- **View reconciliation** (`metrics.js`): every time a filter changes, the dashboard checks that the headline sales, margin and opex equal the totals in the product, channel, customer, region and expense-account breakdowns, the sales rep breakdown, and that the open order layers add up to the open orders in `region_month`.
- The *Data quality and reconciliation* panel at the bottom of the dashboard shows these results.
- **Tests:**
  - `tests/test_pipeline.py` corrupts copies of the CSVs: a conflicting duplicate key, a broken margin, a malformed row, text in a numeric field, and an orphan customer. Each test checks that the run fails and nothing is published.
  - `integrity.test.js` checks that the browser gate catches a tampered file, a dropped row and a changed total.
  - It also checks that every month × mode × region view reconciles.

### Data warehouse (`output/warehouse/`)

Step 4 models the validated source data as a star schema: dimensions describe the business entities, facts hold the measures at a stated grain and link to the dimensions through integer surrogate keys. Every table and column is defined once in `etl/warehouse.py`, which also generates `schema.sql` (the DDL, with each table's grain and each column's meaning).

| Table | Type | Grain |
|---|---|---|
| `dim_date` | dimension | calendar month (fiscal year, quarter, month, has actuals) |
| `dim_region` | dimension | sales region |
| `dim_customer` | dimension | customer, with channel, sales rep and receivables account |
| `dim_product` | dimension | item-branch key, with item number, description and product line / type / sub group / group |
| `dim_account` | dimension | GL account, with description and account group |
| `fact_sales` | fact | invoiced order line: quantity, price, sales, cost, margin |
| `fact_open_orders` | fact | open order line: open amount, age, review layer and flags |
| `fact_sales_budget` | fact | region × month: sales budget |
| `fact_expenses` | fact | region × month × account: actual and budget |
| `fact_ar_snapshot` | fact | receivables account (undated snapshot): ageing buckets, credit limit |
| `fact_inventory_snapshot` | fact | stocked item (undated snapshot): units, cost, value, turns, months of cover |

- **Formats.** `warehouse.sqlite` declares the types, primary keys and foreign keys, so SQLite enforces them, and it opens in any SQL tool. `csv/` holds one file per table.
- **Checks (W01–W05, all blocking).** Primary keys unique and populated; every foreign key found in its dimension; every fact measure reconciles to the input control totals; SQLite holds every row and `PRAGMA foreign_key_check` is clean; inventory product links are consistent.
- **Items.** Order lines use the item-branch key (e.g. `CR-10191`), so that is the grain of `dim_product`. Inventory names items only by description, and 49 of its 824 descriptions belong to more than one item-branch key, so those rows keep the description and leave `product_key` empty rather than guess.
- **Missing lookups** become `Unmapped` (27 items have no product hierarchy; 60 accounts have no description or account group). No fact row is dropped.
- The dashboard's summary files are still built by Transform. The warehouse is an additional, query-friendly model of the same data, and its facts reconcile to the same input totals.

### Output files (`dashboard/public/data/`, ~450 KB in total)

The dashboard loads 15 small pre-aggregated files instead of the 12 MB fact table. Each file has only the detail its panel needs. Two more detailed files (marked `lazy` in the manifest, about 1.9 MB together) are fetched only after the page is shown, and go through the same checksum, row-count and input-total checks before they are used.

| File | Detail level |
|---|---|
| `region_month` | month × region: sales, cost, margin, quantity, lines, budget, open orders |
| `product_month`, `channel_month`, `customer_month` | month × region × product group / segment / customer |
| `expense_month`, `expense_account_month` | month × region × account group; month × account |
| `ar_accounts`, `inventory_by_band`, `inventory_slow_movers` | undated snapshot positions |
| `open_orders_layers` | order month × region × review layer: open amount and lines (reconciled to the input open-order total and line count), split by age and customer activity |
| `product_customer_month`, `product_item_month` (lazy) | month × region × product group × customer; month × region × item: sales, margin, quantity (reconciled to the input totals) |
| `items` | item lookup: key, description, product group |
| `open_orders_top` | the 10 largest open orders per region, with their age and customer status |
| `customers`, `calendar` | lookup tables for the dashboard |
| `manifest.json`, `dq_report.json` | checksums, control totals and the full check results |

## How to read the dashboard

- **Reporting month** is `YYYYMM`. It defaults to **May 2012**, the latest month that has actuals (HistoryFlag = 1 and sales recorded). **The data does not confirm that May 2012 is a closed month**, so the page says so and you can pick an earlier month. Budgets run to December 2012.
- **Year to date / Month** switches the comparison period. Prior year means the same months one year earlier.
- **Region filter.** Click a region (in the filter bar or the region table) to show only that region. **All** returns to every region. To compare a few regions, Ctrl-click (⌘-click on Mac) to add or remove regions. All headline figures, call-outs and breakdowns follow the selection.
- **Split charts by region.** Breaks every breakdown down by region:
  - the monthly trend becomes one small chart per region, each with its own scale;
  - product-group changes are stacked by the region that drove them;
  - channel sales, expense groups and the open-order book are split by region;
  - customer rows show their region.

  Each region keeps the same colour everywhere, whatever is selected.
- **Largest operating expense overspend.** The fifth headline tile names the account furthest over budget (actual minus budget) in the selected reporting month, with the runner-up. Expense accounts are not split by region in the source, so this figure is company-wide and the tile says so when a region is selected.
- **Monthly sales by channel and product group.** The *Channel* and *Product group* filters on the monthly sales chart show the trend for one channel, one product group, or both together. Budget exists only by region and month, so a filtered trend is compared with the same month a year earlier instead, and the chart says so. Both filters together use the customer-level detail file, so that combination is available once it has loaded.
- **Shareable views.** The filter state is kept in the URL, e.g. `?regions=Asia,Europe&split=1&channel=Bottle%20Shops&group=Alcoholic%20Beverages`.
- **Region checks in the browser.** Each time the filters change, the dashboard checks that the regional pieces add up to the totals shown.
- **Budget** is the sales budget for each region and month, compared with *Sales Amount* on invoiced lines.
- **Gross margin** is Sales Amount minus Sales Cost Amount. **Margin after opex** is gross margin minus operating expenses from `Expenses.csv`.
- **Receivables and inventory** have no snapshot date. They are shown as undated, company-wide positions and the filters do not affect them.
- **Open order book** is the *Open Order Amount* on open orders, grouped by the order line's `YYYYMM`. The chart stacks each month by two business questions: is the order 6 or more months older than the latest actuals month, and does the customer have any sales so far in the latest actuals year (or by region in split mode). Each line has exactly one status:

  | Status | All regions |
  |---|---|
  | 6+ months old, customer not buying | 4.53M |
  | 6+ months old, customer still buying | 1.36M |
  | Recent, customer not buying | 117K |
  | Recent, active customer | 35K |

  The four add back to the reported 6.04M, which still reconciles to the source. A table lists the largest open orders, each with its status, so they can be followed up.

- **What drove the product group change.** Pick a product group (it defaults to the largest decline) to see the customers and items that contributed most to its change, plus an *All other* row so the parts add back to the total. If the detail files fail verification, or do not add back to the product total, the panel shows no figures. The product-decline attention item names the largest customer and item behind it.
- **Sales rep panel.** Customers grouped by their sales rep (`CustomerMaster` → `SalesRepMaster`), worst change vs prior year first. Click a rep to see their customers, each with their channel, main product group and the last month they bought anything. *Channel* and *Product group* filters restrict the panel to one channel or product group (the product group filter becomes available once the detail files have loaded). Sales rep is the only customer grouping with names; Business Family, Zone Mgr, Regional Sales Mgr and Distribution Channel Mgr are codes with no lookup table, and there is no parent-company link between customers.
- **Inventory by stock-turn band.** Turns are `ThroughputQty ÷ StockOH` (this matches the source's `ClassTurns` for every item with stock). The slow end is split into *Under 1*, *1–2* and *2–3*. The slow-movers table ranks items by stock value beyond 12 months of cover, the part a year's demand would not use up, so dead and very slow stock comes first. The source does not say what period throughput covers; months of cover assume a year.

### Things noticed in the data

- **Fact table row types.** `FactTable` mixes 4 kinds of row:
  - 54,947 invoiced lines, which carry all the sales;
  - 1,295 open orders, which carry all the open-order value;
  - 1,001 cancelled or back-ordered lines with no amounts;
  - 16,174 rows with no customer.

  The pipeline checks that amounts appear only on the right kind of row.
- **Regional expenses look allocated, not booked locally.** Every region shows exactly the same expense variance against budget in every month. Judge cost control at company level.
- **Sales are concentrated and swing a lot from year to year.** One customer bought 9.2M in 2011 and nothing so far in 2012, and regional growth rates swing hugely. The dashboard flags customers lost and shows growth off a tiny base as ">+999%".
- **The open-order book looks stale.** 97% of the 6.04M is dated Sep–Nov 2011, 4.64M is for customers with no 2012 sales, and only 35K is recent and from customers still buying. Two customers (Paracel and Renegade info Crew) hold 4.1M of it. Cancellations stop completely from December 2011, which suggests the old orders were never cleaned up rather than being real backlog.
- **The customer losses cluster in October 2011.** 17 customers last bought that month; they had 10.9M of sales in 2011 (39% of the year). By sales rep, Karl Anderson's book (Paracel and Fins) went from 3.72M in YTD May 2011 to nothing, while Michael Stephens (Tandy Corporation) and Edward Smith (Road Warrior, Unison) grew by 3.79M and 2.63M.
- **The Alcoholic Beverages decline (−419K, −84%) is one customer.** J. S. Lee Associates (Europe, Bottle Shops) bought 438K of Walrus White Zinfandel Wine in YTD May 2011, in bulk orders of 600–1,600 units at 119.03 a unit, and nothing in 2012. Without that customer the product group grew from 59K to 78K (+33%).
- `AccountMaster` lists 52 balance-sheet accounts whose group is not in `AccountGroupMaster`. No expenses are booked to them, so this is a warning, not a failure.

### Deliberately not used

- `OrderDate`, `Promised Delivery Date` and the `Late Shipment` flag. They use a different date basis, and the brief rules them out for periods and delivery performance.
- `CustomerAddressMaster`. Its countries (Australia and New Zealand) contradict its US cities and zip codes, so region is taken from the fact table instead.
- `LanguageList` and `Translations` (helpers for the old app's interface).

## Repository layout

```
etl/                 Python pipeline (config, extract, validate, transform, load, pipeline, open_orders, inventory)
tests/               pipeline tests (pytest)
dashboard/           React + Vite + Recharts dashboard
  src/data/          integrity.js (browser DQ gate), metrics.js (all calculations)
  src/components/    charts, tables, DQ panel
data/                put the source CSVs here (not committed)
output/audit/        DQ report, check list, de-dup log, extract manifest (generated)
output/warehouse/    star schema: warehouse.sqlite, csv/, schema.sql (generated)
ETL.ipynb            early exploration notebook (not used by the pipeline)
```

## Next steps with more time

- Confirm the last closed month with Finance, and add a period-close flag to the pipeline.
- Agree how regional expenses are allocated, and whether Late Shipment can be rebuilt on a valid date basis.
- Add an as-of date for receivables and inventory so DSO and stock cover can be shown.
- Put account-level expenses by region into the output files so the expense table can be filtered by region.
- Run the pipeline in CI and keep each run's audit output in a dated folder.
