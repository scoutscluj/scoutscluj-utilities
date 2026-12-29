## ADDED Requirements

### Requirement: Explain the national period
Financial staff SHALL be able to inspect limited evidence from one matching national fee period through MCP without changing the ledger or submitting a national payment.

#### Scenario: Explicitly unpaid
- **WHEN** the period shows zero paid and the exact expected amount due in RON without conflicting flags
- **THEN** identify the unpaid period separately from missing or inconsistent evidence

#### Scenario: Unrecognized credit
- **WHEN** the fee data is incomplete or inconsistent
- **THEN** show the reason and preserve balances

#### Scenario: Compact annual price
- **WHEN** the member record omits currency
- **THEN** check currency on the uniquely matched catalog price, the product and the period, rejecting conflicts
- **AND** if currency is absent throughout, accept only complete October to September coverage with twelve paid months, zero remaining and the exact assigned ONCR tariff, for read-only recognition
- **AND** never authorize a payment submission using inferred currency

### Requirement: Accept the paid base amount after receipt entry
Authorized financial staff with MCP write access SHALL be able to accept an already paid base tariff directly with an audit event, subject to reconciliation checks.

#### Scenario: Exact adjustment
- **WHEN** clean manual payments cover the base price and only the five-lei processing increment remains
- **THEN** reduce only the obligation to the base price without creating or changing receipts, allocations or national credit

#### Scenario: Old unpaid card attempts
- **WHEN** financial staff complete an exact reconciliation and existing dues attempts are over 48 hours old, have no receipt and are no longer starting
- **THEN** hold those attempts for review, suppress payment links and prevent automatic allocation of a late callback without cancelling any payment
