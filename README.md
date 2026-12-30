<div align="center">

# Trade

**Practise trading Indian shares with real prices and pretend money.**

![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white) ![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)

<img src="docs/screenshot.jpg" width="860" alt="Trade">

</div>

A trading desk for someone starting out: real NSE prices, ₹10,00,000 of pretend money, and honest feedback about how you trade. Nothing is ever sent to a broker.

## Four ways to practise
- **Desk:** live prices with market, limit, SL and SL-M orders, delivery and intraday, brackets with a stop and target, and GTT stops.
- **Lessons:** six short stories on an invented exchange. A headline lands, the market moves, and you decide.
- **Replay:** relive a recent market day minute by minute, with the rest of the day hidden.
- **Journal:** win rate, profit factor, drawdown, how often you used a stop and what charges cost you. Export it as CSV.

**Charges are real too.** Brokerage, STT, stamp duty, exchange fees and GST come off every trade, because that is where beginners' profits often go.

## Quick start
```bash
git clone https://github.com/jkernel2711/trade-desk.git
cd trade-desk
python3 server.py
```
Open http://localhost:5213.

On a Mac you can double-click **`OPEN.command`** instead. Needs Python 3 and an internet connection. There are no packages to install.

## Inside
| | |
|---|---|
| `server.py` | Serves the app and fetches prices |
| `js/core/broker.js` | Order checks, fills, margin and positions |
| `js/core/charges.js` | Indian equity charges, on 2025-26 rates |
| `js/core/sim.js` | The invented exchange behind the lessons |
| `js/core/analytics.js` | The journal's numbers |

Prices come from Yahoo Finance and can be delayed. Charges are a teaching estimate, not a contract note. This is for learning and is not financial advice.
