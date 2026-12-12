# Kalki social graph protocol

## Public events and delegation

Part 06 extends the existing canonical `kalki.social.v1` event envelope. The type names are also the exact delegation scopes.

| Types | Signed payload |
|---|---|
| `reaction.like`, `reaction.unlike`, `repost.create`, `repost.delete` | `publicationId` |
| `follow.create`, `follow.delete` | `targetProfileId` |
| `publication.quote` | `publicationId`, `quotedPublicationId`, `content`, `attachments`, `contentWarning` |

IDs are lowercase UUIDs. Quotes use the existing publication validation and media limits. Signed payloads are strict. There are no toggle events, financial permissions, or signed preference events. `Authorize Kalki social engagement` is the wallet message heading for claims containing a new scope. Older profile-only and publishing-only headings and signature bytes remain valid for their original scopes. A device upgrade requires a fresh CIP-8 wallet signature and proof of possession. It retains the seven-day lifetime and uses the existing atomic rotation flow.

The existing event endpoint continues to authenticate the session, bind the actor and verify the exact canonical bytes, signer, scope, origin, network and delegation lifetime. A successful event still advances exactly one sequence. Newly signed redundant edge actions are accepted with `changed: false`, stored with `projection_changed = false`, and produce no outbox row. A verified identical retry returns the original event ID, acceptance time and changed status with `duplicate: true`. It performs no projection or outbox write. New actions with an old sequence or changed payload are rejected.

## Storage and concurrency

`0003_social_graph_and_engagement.sql` adds `publication_reactions`, `follows`, `reposts`, `bookmarks`, `profile_blocks`, and `profile_mutes`. The like identity is publication, profile and type. The follow identity is follower and target with a self-follow constraint. Reposts have a stable UUID per actor/publication pair. Undo clears the active flag. Reposting again retains the UUID and records a new activity time. Reactions and follows remove the current edge on undo. Signed events and prior publication versions remain in history. The nullable `publications.quoted_publication_id` is an immutable reference from a new top-level publication. Editing a quote changes only its own commentary and media. A deleted or restricted original becomes an unavailable placeholder. Only one preview level is read and the snippet is capped at 280 code points. Warned original text is omitted from the preview.

The ingestion transaction locks the delegation, then the actor profile with `FOR NO KEY UPDATE`. New cross-profile follows, likes, replies, reposts, and quotes then take a transaction-scoped advisory lock for the two profile UUIDs sorted lexically. The same lock protects block and unblock. After taking the pair lock, the transaction checks both block directions. Publication-target actions then lock the publication and check active/public status. The actor lock allows foreign-key key-share locks from concurrent writers. The sequence, accepted event, projection, and outbox insert commit together. Failed projections or authorization checks roll back. Removal actions remain available to their owner after the target becomes inaccessible. [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html)

Engagement counts are authoritative indexed query results from active reactions and reposts, public active replies and quotes, and follow edges. Counts are viewer-independent. There are no stored counters to repair or reconcile. Publication pages batch author, media and quote preview queries. Viewer fields are computed from the current session and responses use `Cache-Control: no-store`.

## Private preferences and visibility

Bookmarks are keyed by internal session owner and publication. Blocks and mutes are keyed by owner and target profile, with self-relations rejected. These routes authenticate the owner and enforce Origin on writes. Their PUT and DELETE operations are idempotent and they never write public events or outbox records. A saved publication that becomes unavailable remains removable through a neutral bookmark row. There are no public bookmark counts, blocked-by lists, or private preference notifications. Mutes stay active until removed.

A block in either direction prevents new targeted social interactions. It hides affected profiles from both viewers' personalized feed surfaces, without rewriting previously signed follow relationships. Those edges become effective again when neither direction blocks. Mutes suppress the target only for the muting viewer and allow interactions. Timeline visibility also checks repost attribution and quoted content. Explicit public profile, follower, and publication navigation can still expose public content, regardless of a viewer's mute. Blocking cannot make public information confidential or prevent independent chain activity. The same pair policy is available to future interaction handlers.

## Reads and chronology

`GET /api/v1/profiles/[handle]/followers` and `following` read the same follow edge table and expose public profiles with optional viewer follow and mutual flags. `graph` provides counts and owner-specific controls. `GET /api/v1/profiles` lists up to three recent profiles for a signed-in viewer in timestamp order, filtered using the same privacy policy. Profile publication lists add `list=reposts`. `GET /api/v1/feed/following` combines followed profiles' active top-level publications, quotes and repost activity. Each repost is a separate activity with original authorship and reposter attribution. Multiple reposters can show the same publication independently. Latest uses public top-level publications with privacy filtering for a signed-in viewer. The feed applies no ranking.

Lists use at most 20 rows per page. Publication and relationship cursors retain the encoded timestamp and UUID. Mixed activity uses `post.` or `repost.` followed by the existing unpadded base64url cursor. It sorts descending by database timestamp, raw UUID, and activity kind with reposts first on a complete tie. Item IDs use `post:` and `repost:` prefixes. Removal of an original excludes its reposts. A quote with its own visible commentary survives removal of the original.

The [publication protocol](publications.md) defines canonical bytes, signature encoding, sequence policy, media custody and historical retention. Part 07 can reuse these filter and cursor functions for additional reads.
