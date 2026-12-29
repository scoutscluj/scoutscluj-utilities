## ADDED Requirements

### Requirement: Explain the national period
Financial staff SHALL be able to inspect limited evidence from one matching national fee period through MCP without changing the ledger or submitting a national payment.

#### Scenario: Explicitly unpaid
- **WHEN** the period shows zero paid and the exact expected amount due in RON without conflicting flags
- **THEN** identify the unpaid period separately from missing or inconsistent evidence

#### Scenario: Unrecognized credit
- **WHEN** the fee data is incomplete or inconsistent
- **THEN** show the reason and preserve balances

### Requirement: Accept the paid base amount after receipt entry
Authorized financial staff with MCP write access SHALL be able to accept an already paid base tariff directly with an audit event, subject to reconciliation checks.

#### Scenario: Exact adjustment
- **WHEN** clean manual payments cover the base price and only the five-lei processing increment remains
- **THEN** reduce only the obligation to the base price without creating or changing receipts, allocations or national credit
