# Individual local access for adults affiliated with another center

## Why

Four active adult members are affiliated with Deva in Membri Scout but work as leaders/scouters in Cluj. Exact identity lookup currently excludes every identity outside the configured center, so local responsibilities cannot grant them normal member access.

## What Changes

- Super administrators can preview an exact Orgo ID or member card ID from Admin → Utilizatori → Acces din alte centre, verify the person's name and original center, and approve a local adult category with a reason before their first login.
- Store approval separately from upstream affiliation; use the existing unique Orgo identity and existing local responsibility controls.
- Refresh approved identities individually, retaining approval and local mandates across synchronization. Inactive/missing identities lose access; unapproved identities remain excluded.
- Revoke approval and end active local mandates atomically. Deny subsequent authenticated requests and sign-in for disabled approved external accounts, including previously coordinated resources. Reapproval does not restore ended mandates or elevated roles.
- Keep approved members' local responsibility/profile changes local. No affiliation, source role, fee or membership transfer is written to another center.
- Audit approval/revocation with actor, member identity, source center and reason.

## Authorization

The user approved this solution, explicitly requested implementation and then authorized publishing it when ready. Individual IDs will be provided later. This change creates the management mechanism and grants no real person's access.

## Impact

Additive migration on `scout_members`, authenticated member API endpoints with fresh super-admin authorization, a dedicated admin page linked from users, and refresh/session integration. Upstream availability and server token permission to read the exact external identity are required; failures preserve existing approvals and do not silently approve unverifiable identities.
