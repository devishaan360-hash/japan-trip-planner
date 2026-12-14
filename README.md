# Japan trip planner (Feb–Mar 2027)

Plan the Balod → Japan trip: choose how to reach the gateway city (train or flight),
pick the international route, set nights per city, tick sights, and compare
hotel and Airbnb-style rental charges.

## Live prices
The **↻ Refresh live prices** button asks this site's server for:
- today's cheapest Google Flights fares for every route, for your dates
- hotel rates (3★/4★/5★) and vacation-rental rates in each city, for your nights

The server gets them from SerpApi. Without a key, the page still works with estimates.

## Run
```
SERPAPI_KEY=your_key npm start
```
Open http://localhost:3000.

## Render
Web service, runtime Node, build `npm install`, start `node server.js`.
Add the environment variable `SERPAPI_KEY` in the Render dashboard (Environment tab).
The free SerpApi plan gives 250 searches a month; one full refresh uses about 20–30,
and results are cached for 12 hours.
