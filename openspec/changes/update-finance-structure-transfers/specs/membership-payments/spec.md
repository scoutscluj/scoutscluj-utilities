## ADDED Requirements

### Requirement: Structure reporting
The finance registry SHALL filter by persisted primary structure and report remaining balances grouped by structure and primary unit.
#### Scenario: Export a structure
- **WHEN** a finance user chooses Florești and exports arrears
- **THEN** the CSV contains all collectible positive balances for that period and structure, including partial payments after national credit and explicit review flags

### Requirement: Combined national transfer
Finance staff SHALL see eligible and selected national subtotals by structure and one combined amount for the selected period.
#### Scenario: Confirm with exceptions
- **WHEN** staff select all eligible members across pages and structures and deselect exceptions
- **THEN** confirmation records one batch and queues automatic Orgo marking for each included obligation only
- **AND** obligations with any direct national credit, unresolved payment review, missing payment, or previous transfer do not contribute
