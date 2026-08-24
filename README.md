# PS Store Region Radar

A local web app that searches the PlayStation Store, compares a selected game across Sony's storefront locales, converts prices to EUR, and sorts from cheapest to most expensive.

## Run

```powershell
npm start
```

Then open:

```text
http://localhost:4173
```

## Notes

- Regions are loaded from Sony's PlayStation country selector.
- Store data comes from the public PlayStation Store `chihiro` endpoints.
- If Sony blocks text search with `403`, paste a PlayStation Store product or concept URL. The app will use Sony's newer GraphQL pricing endpoint for the comparison.
- EUR conversion uses live rates from `open.er-api.com`.
- Regional games sometimes have different product IDs. The app labels matches as `exact locale`, `exact id`, or `title match` so you can spot less certain rows.
