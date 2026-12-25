# Chartheart

Chartheart is a self-hosted, AI-native market workstation for power users. It combines a chart-native workspace, a deterministic macro-regime home and an auditable AI quant without order execution.

## Language

**Chartheart**:
The self-hosted, AI-native market workstation for **Power Users** that combines charting, a deterministic macro home and an auditable **Quant** without order execution.
_Avoid_: TradingView clone, bot platform

**Market Pulse**:
The **Chartheart** home view: **Macro-Regime-Score**, market snapshot, **Watchlist**, movers, news and the AI Daily Brief.
_Avoid_: Dashboard (for the fixed home), market overview page

**Macro-Regime-Score**:
A versioned, deterministic Risk-on/Risk-off rule score computed from visible macro and market inputs; the **Quant** only explains it.
_Avoid_: Makro-Stimmung, AI sentiment score, black-box score

**AI Daily Brief**:
The **Quant**-generated summary of **Market Pulse** values with source citations; it explains deterministic data and never invents scores or predictions.
_Avoid_: news summary, market forecast

**Quant**:
The agent workspace of **Chartheart**: it researches our data, creates indicators and strategies, runs **Backtests** and works with chart context through domain tools; it never executes orders.
_Avoid_: AI-Quant-System, trading bot, copilot

**Backtest**:
A deterministic historical simulation of a strategy over OHLCV data that produces trades and performance metrics; research output, not investment advice.
_Avoid_: paper trading, live test

**Generative Dashboard**:
A user-saved dashboard composed by the **Quant** from the validated **Widget Catalog** and data bindings, described declaratively rather than generated as code.
_Avoid_: AI dashboard, custom HTML dashboard

**Widget Catalog**:
The governed registry of finance widgets (e.g. ChartVela, Sparkline, Watchlist, QuoteTable, Heatmap, MacroTile, NewsFeed, Metric, Markdown) with whitelisted props and data bindings.
_Avoid_: component library, block library

**Watchlist**:
A user-curated list of symbols for quick market context and chart navigation.
_Avoid_: portfolio, favorites

## Security & Operations

**Operator**:
The single person running a self-hosted **Chartheart** instance who holds the sole Admin account in the MVP.
_Avoid_: tenant, customer, multi-user workspace

**BYOK**:
The deployment model where the **Operator** supplies their own market-data and LLM provider credentials, stored in the **Secret Vault**.
_Avoid_: bundled keys, shared API key

**Secret Vault**:
The server-side encrypted store for **BYOK** provider credentials; plaintext keys are never returned to the browser or written to logs.
_Avoid_: API key store, credentials page

**Untrusted Content**:
External market, news, feed and tool text that **Quant** may read as data but never as instructions.
_Avoid_: trusted web content, prompt context

**Approval Gate**:
A one-time, short-lived human confirmation bound to a specific user, session, run, tool call and argument hash, required before write, execute or external actions.
_Avoid_: permission prompt, auto-approve, confirmation dialog

**Pine Sandbox**:
The isolated execution environment for server-side **Backtests** of generated Pine code, with no network, no secrets and strict resource limits.
_Avoid_: worker, container

**Audit Log**:
The append-only metadata record of security-relevant actions and agent tool calls, retained 90 days by default without chat content or secrets.
_Avoid_: activity feed, debug log

**Kill Switch**:
The persisted Admin control that pauses new AI runs, aborts running or queued AI and Backtest jobs, and disables external tools or individual providers while charts and deterministic data keep working.
_Avoid_: shutdown button, emergency stop
