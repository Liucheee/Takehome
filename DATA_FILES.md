# Data files and context

These files are an old sample business dataset, not IMC trading or financial records. They cover sales and orders, budgets, expenses, customers and products, plus inventory and receivables. No external research about the sample company is needed.

For this exercise, use `YYYYMM` as the reporting month. In the CSVs it is expressed as the first date of the month. `MonthlyRegionKey` identifies the reporting month and region; `Budget Amount` is the sales budget at that level. `OrderDate` and `Promised Delivery Date` come from a different date basis in this legacy sample and must not be used to infer reporting periods or delivery performance. Calendar fields relate to `YYYYMM`.

No snapshot date is supplied for inventory or receivables. Monetary amounts are on a common sample currency basis; no currency conversion is required. Do not label them as a specific national currency. The supplied data does not establish the business's latest completed reporting month.

CSV files are UTF-8. The literal `\N` denotes a missing value; an empty string is distinct. Treat identifiers as identifiers, including those that look numeric. `DATA_FILES.md` describes the available tables and fields.

## ARSummary-1.csv

292 rows.

`CustKeyAR`, `ARAge`, `ARAgeBal`

## ARSummary.csv

73 rows.

`CustKeyAR`, `ARGross`, `AROpen`, `ARCurrent`, `AR1-30`, `AR31-60`, `AR60+`, `ARCredit`, `ARSalesPerDay`, `ARAvgBal`

## AccountGroupMaster.csv

27 rows.

`AccountGroup`, `AccountGroupDesc`

## AccountMaster.csv

103 rows.

`Account`, `AccountGroup`

## Accounts.csv

45 rows.

`Account`, `AccountDesc`

## Budget.csv

216 rows.

`MonthlyRegionKey`, `Budget Amount`

## Calendar.csv

36 rows.

`Fiscal Quarter`, `Fiscal Year`, `FiscalMonth`, `FiscalMonthNum`, `FiscalRollQt`, `YYYYMM`

## ChannelMaster.csv

8 rows.

`Segment`, `SegmentDesc`, `SegmentGroup`

## CustomerAddressMaster.csv

130 rows.

`Address Number`, `City`, `Country`, `Customer Address 1`, `State`, `Zip Code`

## CustomerMap.csv

73 rows.

`CustKey`, `CustKeyAR`

## CustomerMaster.csv

130 rows.

`Address Number`, `Business Family`, `Segment`, `Customer`, `Customer Number`, `Customer Type`, `Distribution Channel Mgr`, `Division`, `Phone`, `Region Code`, `Regional Sales Mgr`, `Zone Mgr`, `Sales Rep`

## Expenses.csv

7,447 rows.

`MonthlyRegionKey`, `Account`, `ExpenseActual`, `ExpenseBudget`

## FactTable.csv

73,417 rows.

`MonthlyRegionKey`, `Region`, `Address Number`, `CustKey`, `Invoice Number`, `Item-Branch Key`, `Late Shipment`, `Line Desc 1`, `Open Order Amount`, `Order Number`, `Order Status`, `OrderDate`, `OrderID`, `OrderStat`, `Promised Delivery Date`, `Sales Amount`, `Sales Cost Amount`, `Sales Margin Amount`, `Sales Price`, `Sales Quantity`, `Ship To`, `YYYYMM`

## HistoryFlag.csv

36 rows.

`YYYYMM`, `_HistoryFlag`

## InventoryBalances.csv

836 rows.

`Line Desc 1`, `ClassTurns`, `ThroughputQty`, `CostPrice`, `StockOH`

## ItemBranchMaster.csv

906 rows.

`Item-Branch Key`, `Short Name`

## ItemMaster.csv

826 rows.

`Product Group`, `Product Line`, `Product Sub Group`, `Product Type`, `Short Name`

## LanguageList.csv

714 rows.

`_LANGUAGE`

## ProductGroupMaster.csv

17 rows.

`Product Group`, `Product Group Desc`

## ProductSubGroupMaster.csv

70 rows.

`Product Sub Group`, `Product Sub Group Desc`

## ProductTypeMaster.csv

31 rows.

`Product Type`, `Product Type Desc`

## SalesRepMaster.csv

64 rows.

`Sales Rep`, `Sales Rep Name`

## Translations.csv

120 rows.

`Index`, `English`, `Japanese`, `French`, `German`, `Portuguese`, `Spanish`, `Bulgarian`
