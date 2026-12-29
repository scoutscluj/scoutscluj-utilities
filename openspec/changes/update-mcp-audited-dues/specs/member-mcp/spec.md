## ADDED Requirements

### Requirement: Audited collection and synchronization
Resurse SHALL execute authorized receipt entry, allocation, validated reassignment, national rechecks, and administrator Orgo synchronization directly for writable MCP connections. Domain authorization, transaction checks and idempotency SHALL remain in effect. Sensitive reversals SHALL require owner confirmation.

#### Scenario: An authorized collection
- **WHEN** a caller with write scope and collection rights records a supported bank receipt
- **THEN** record the receipt and allocation with an audit trail linked to the operation
- **AND** replaying the key or reusing the reference cannot add another receipt

#### Scenario: A legacy pending request
- **WHEN** the execution policy changes
- **THEN** an earlier pending request never runs automatically

#### Scenario: An allocation reversal
- **WHEN** financial staff request a reversal
- **THEN** the ledger stays unchanged pending the owner's decision in Resurse
