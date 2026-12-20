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

   Output: `dashboard/public/data/*.json` for the dashboard, plus an audit trail in `output/audit/`. The exit code is non-zero if any blocking check fails.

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
| 2. Validate | `validate.py` | Converts types. Removes duplicate keys (see below). Proves the rules that Transform relies on: referential integrity, `Sales = Cost + Margin` on every line, `MonthlyRegionKey = Region_YYYYMM`, the fact row types, AR ageing agreeing with the AR summary, a contiguous calendar, and a budget row for every region and month. Warns about open order lines that look unreliable (see *Open order book* below) and about months whose invoice lines repeat an earlier month (see *Copied months* below). |
| 3. Transform | `transform.py` | Builds the aggregates. Every join goes through `safe_join`, which first checks the lookup key is unique, then checks that the join added or lost no rows and changed no measure total. Budget is joined only after sales are aggregated to region × month, so it can never be repeated across sales lines. |
| 4. Load | `load.py` | Writes compact columnar JSON. Re-reads every file and **reconciles each measure to the input control totals**, allowing for nothing beyond the worst-case rounding error. Writes `manifest.json` with checksums and control totals. Files are written to a staging folder and only swapped in when every check has passed. |

`pipeline.py` runs the 4 steps in order. If a step fails, the run stops, `output/audit/dq_report.json` and `dq_checks.csv` record why, and the dashboard's data folder keeps the last good data.

### Duplicate keys

Every lookup key is checked for uniqueness before it is used in a join. Duplicates are resolved only by rules that lose no information, and each dropped row is written to `output/audit/dedupe_log.csv`:

| Table | Problem found | Resolution |
|---|---|---|
| `AccountGroupMaster` | 27 rows but only 3 keys (each row repeated 9 times) | Exact duplicate rows dropped |
| `InventoryBalances` | 12 product names appear twice: once with data, once completely empty | Empty copy dropped |

Any other duplicate key, where two rows share a key but carry different data, is a **blocking failure**: the pipeline will not guess which row is right. The tests prove this.

### Data-quality checks

- **Pipeline:** about 290 checks across extract, validate, transform and load. The full list is in `output/audit/dq_checks.csv`. A failed check stops the run before anything is published.
- **Browser** (`dashboard/src/data/integrity.js`): before rendering, the dashboard checks the SHA-256 and row count of every file. It re-adds every measure column and compares the result with both the manifest total and the **input total from the raw CSVs**. Any mismatch shows a "Dashboard blocked" screen instead of figures.
- **View reconciliation** (`metrics.js`): every time a filter changes, the dashboard checks that the headline sales, margin and opex equal the totals in the product, channel, customer, region and expense-account breakdowns, the sales rep breakdown, and that the open order layers add up to the open orders in `region_month`.
- The *Data quality and reconciliation* panel at the bottom of the dashboard shows these results.
- **Tests:**
  - `tests/test_pipeline.py` corrupts copies of the CSVs: a conflicting duplicate key, a broken margin, a malformed row, text in a numeric field, and an orphan customer. Each test checks that the run fails and nothing is published.
  - `integrity.test.js` checks that the browser gate catches a tampered file, a dropped row and a changed total.
  - It also checks that every month × mode × region view reconciles.

### Output files (`dashboard/public/data/`, ~450 KB in total)

The dashboard loads 15 small pre-aggregated files instead of the 12 MB fact table. Each file has only the detail its panel needs. Two more detailed files (marked `lazy` in the manifest, about 1.9 MB together) are fetched only after the page is shown, and go through the same checksum, row-count and input-total checks before they are used.

| File | Detail level |
|---|---|
| `region_month` | month × region: sales, cost, margin, quantity, lines, budget, open orders |
| `product_month`, `channel_month`, `customer_month` | month × region × product group / segment / customer |
| `expense_month`, `expense_account_month` | month × region × account group; month × account |
| `ar_accounts`, `inventory_by_class`, `inventory_slow_movers` | undated snapshot positions |
| `open_orders_layers` | order month × region × credibility layer: open amount and lines (reconciled to the input open-order total and line count) |
| `product_customer_month`, `product_item_month` (lazy) | month × region × product group × customer; month × region × item: sales, margin, quantity (reconciled to the input totals) |
| `items` | item lookup: key, description, product group |
| `month_copies` | one row per actuals month: the earlier month it most resembles and how many invoice lines are identical (lines and sales reconciled to the input totals) |
| `open_orders_top` | the 10 largest open orders per region, with the flags that apply to them |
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
- **Largest product group change, month on month.** The fifth headline tile names the product group whose sales changed most (up or down) between the selected reporting month and the month before, with the runner-up. It follows the region filter, and always compares single months whatever the Year to date / Month toggle says. It warns when the selected month is a copied month.
- **Monthly sales by channel and product group.** The *Channel* and *Product group* filters on the monthly sales chart show the trend for one channel, one product group, or both together. Budget exists only by region and month, so a filtered trend is compared with the same month a year earlier instead, and the chart says so. Both filters together use the customer-level detail file, so that combination is available once it has loaded.
- **Shareable views.** The filter state is kept in the URL, e.g. `?regions=Asia,Europe&split=1&channel=Bottle%20Shops&group=Alcoholic%20Beverages`.
- **Region checks in the browser.** Each time the filters change, the dashboard checks that the regional pieces add up to the totals shown.
- **Budget** is the sales budget for each region and month, compared with *Sales Amount* on invoiced lines.
- **Gross margin** is Sales Amount minus Sales Cost Amount. **Margin after opex** is gross margin minus operating expenses from `Expenses.csv`.
- **Amounts** are in the common sample currency, with no currency symbol.
- **Receivables and inventory** have no snapshot date. They are shown as undated, company-wide positions and the filters do not affect them.
- **Open order book** is the *Open Order Amount* on open orders, grouped by the order line's `YYYYMM`. The open order panel shows the reported total and how much of it is flagged. The chart stacks each month by credibility layer (or by region in split mode). Each line counts once, in the first layer that applies (`etl/open_orders.py`):

  | Layer | Rule | All regions |
  |---|---|---|
  | Duplicate copy | same order, item, month and amount as another open line | 751K (7 lines) |
  | Larger than item ever invoiced | above the item's largest invoiced line | 3.28M (110 lines) |
  | Customer not buying | customer has no invoiced sales in the latest actuals year (2012) | 1.01M (364 lines) |
  | 6+ months old | none of the above, but 6 or more months before the latest actuals month | 967K (728 lines) |
  | Recent, no flag | none of the above | 34K (86 lines) |

  These are review flags, not corrections. The reported total is unchanged and still reconciles to the source. The pipeline logs the duplicate and oversized lines as warnings (`V12`). A table lists the largest open orders so they can be followed up.

- **What drove the product group change.** Pick a product group (it defaults to the largest decline) to see the customers and items that contributed most to its change, plus an *All other* row so the parts add back to the total. If the detail files fail verification, or do not add back to the product total, the panel shows no figures. The product-decline attention item names the largest customer and item behind it.
- **Sales rep panel.** Customers grouped by their sales rep (`CustomerMaster` → `SalesRepMaster`), worst change vs prior year first. Click a rep to see their customers, each with their channel, main product group and the last month they bought anything. *Channel* and *Product group* filters restrict the panel to one channel or product group (the product group filter becomes available once the detail files have loaded). Sales rep is the only customer grouping with names; Business Family, Zone Mgr, Regional Sales Mgr and Distribution Channel Mgr are codes with no lookup table, and there is no parent-company link between customers.
- **Copied months.** When the selected period contains a month flagged by check V13, a red notice and an attention item say so, and the month picker marks it, e.g. *May 2012 (repeats 2011-11)*.

### Things noticed in the data

- **Fact table row types.** `FactTable` mixes 4 kinds of row:
  - 54,947 invoiced lines, which carry all the sales;
  - 1,295 open orders, which carry all the open-order value;
  - 1,001 cancelled or back-ordered lines with no amounts;
  - 16,174 filler rows with no customer.

  The pipeline checks that amounts appear only on the right kind of row.
- **Regional expenses look allocated, not booked locally.** Every region shows exactly the same expense variance against budget in every month. Judge cost control at company level.
- **Sales are concentrated and swing a lot from year to year.** One customer bought 9.2M in 2011 and nothing so far in 2012, and regional growth rates swing hugely. The dashboard flags customers lost and shows growth off a tiny base as ">+999%".
- **The open-order book looks stale and inflated.** 97% of the 6.04M is dated Sep–Nov 2011, and 5.04M (83%) is duplicate copies, lines larger than the item has ever invoiced, or orders from customers with no 2012 sales. Two customers (Paracel and Renegade info Crew) hold 4.1M of it. Cancellations stop completely from December 2011, which suggests the old orders were never cleaned up rather than being real backlog.
- **Some months repeat an earlier month line for line.** For each month the pipeline finds the earlier month with the most identical invoice lines (same customer, item, quantity and amount; invoice numbers always differ). Four months are 90% or more identical and are flagged as copies (check V13, a warning):

  | Month | Repeats | Identical lines |
  |---|---|---|
  | 2010-07 | 2010-01 | 92% of 1,699 |
  | 2011-02 | 2010-11 | 100% of 1,206 |
  | 2011-10 | 2011-08 | 96% of 2,162 |
  | 2012-05 | 2011-11 | 100% of 1,700 |

  Repeats between consecutive months are almost nonexistent, so these are not standing orders. **May 2012, the latest month and the dashboard default, is a complete copy of November 2011**, which adds to the doubt about whether it is a real, closed month. Totals are still published as delivered and reconcile to the source.
- **The customer losses cluster in October 2011.** 17 customers last bought that month; they had 10.9M of sales in 2011 (39% of the year). By sales rep, Karl Anderson's book (Paracel and Fins) went from 3.72M in YTD May 2011 to nothing, while Michael Stephens (Tandy Corporation) and Edward Smith (Road Warrior, Unison) grew by 3.79M and 2.63M.
- **The Alcoholic Beverages decline (−419K, −84%) is one customer.** J. S. Lee Associates (Europe, Bottle Shops) bought 438K of Walrus White Zinfandel Wine in YTD May 2011, in bulk orders of 600–1,600 units at 119.03 a unit, and nothing in 2012. Without that customer the product group grew from 59K to 78K (+33%). Part of the 2011 base is in February 2011, a copied month.
- `AccountMaster` lists 52 balance-sheet accounts whose group is not in `AccountGroupMaster`. No expenses are booked to them, so this is a warning, not a failure.

### Deliberately not used

- `OrderDate`, `Promised Delivery Date` and the `Late Shipment` flag. They use a different date basis, and the brief rules them out for periods and delivery performance.
- `CustomerAddressMaster`. Its countries (Australia and New Zealand) contradict its US cities and zip codes, so region is taken from the fact table instead.
- `LanguageList` and `Translations` (helpers for the old app's interface).

## Repository layout

```
etl/                 Python pipeline (config, extract, validate, transform, load, pipeline, open_orders, month_copies)
tests/               pipeline tests (pytest)
dashboard/           React + Vite + Recharts dashboard
  src/data/          integrity.js (browser DQ gate), metrics.js (all calculations)
  src/components/    charts, tables, DQ panel
data/                put the source CSVs here (not committed)
output/audit/        DQ report, check list, de-dup log, extract manifest (generated)
ETL.ipynb            early exploration notebook (not used by the pipeline)
```

## Next steps with more time

- Confirm the last closed month with Finance, and add a period-close flag to the pipeline.
- Agree how regional expenses are allocated, and whether Late Shipment can be rebuilt on a valid date basis.
- Add an as-of date for receivables and inventory so DSO and stock cover can be shown.
- Put account-level expenses by region into the output files so the expense table can be filtered by region.
- Run the pipeline in CI and keep each run's audit output in a dated folder.
