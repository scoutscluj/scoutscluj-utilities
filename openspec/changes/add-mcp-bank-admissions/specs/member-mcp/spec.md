## ADDED Requirements

### Requirement: Reconcile bank admissions through member MCP
Financial staff SHALL see lifetime admission evidence for fee obligations and available receipt funds after allocations and refunds. Only writable financial staff SHALL prepare bank admission entries through the existing owner confirmation process. The domain ledger SHALL validate the canonical member, tariff and available balance again on execution.

#### Scenario: Mixed transfer
- **WHEN** a bank receipt already covers a fee and has a remaining balance
- **THEN** staff can propose an admission allocation against that balance without another receipt
- **AND** no ledger entry changes before owner confirmation

#### Scenario: Family transfer
- **WHEN** a new transfer covers multiple verified members
- **THEN** a single confirmed bank receipt can fund their admission allocations atomically

#### Scenario: Scoped collector
- **WHEN** a fee collector without financial staff access lists tools
- **THEN** the collector cannot see center-wide admission evidence or prepare admission allocations
