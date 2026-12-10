// DefergraphSchema v1
// Constraints and indexes for the DeferGraph store. Every statement is idempotent.
// Identity: every node carries a globally unique `id`. Per-type ids are prefixed
// with the aircraft type id, for example `B737NG/PACK-L` or `A320CEO/21-52-01`.

// ---------- identity ----------
CREATE CONSTRAINT aircraft_type_id IF NOT EXISTS FOR (n:AircraftType) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT aircraft_id      IF NOT EXISTS FOR (n:Aircraft)     REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT system_id        IF NOT EXISTS FOR (n:System)       REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT mel_item_id      IF NOT EXISTS FOR (n:MelItem)      REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT procedure_id     IF NOT EXISTS FOR (n:Procedure)    REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT capability_id    IF NOT EXISTS FOR (n:Capability)   REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT category_id      IF NOT EXISTS FOR (n:RepairCategory) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT ata_chapter_id   IF NOT EXISTS FOR (n:AtaChapter)   REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT source_id        IF NOT EXISTS FOR (n:Source)       REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT deferral_id      IF NOT EXISTS FOR (n:Deferral)     REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT relief_id        IF NOT EXISTS FOR (n:Relief)       REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT flight_id        IF NOT EXISTS FOR (n:Flight)       REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT techlog_id       IF NOT EXISTS FOR (n:TechLogEntry) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT asset_id         IF NOT EXISTS FOR (n:Asset)        REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT decision_id      IF NOT EXISTS FOR (n:Decision)     REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT airport_id       IF NOT EXISTS FOR (n:Airport)      REQUIRE n.id IS UNIQUE;

// ---------- required properties ----------
CREATE CONSTRAINT system_type_nn   IF NOT EXISTS FOR (n:System)   REQUIRE n.typeId IS NOT NULL;
CREATE CONSTRAINT system_name_nn   IF NOT EXISTS FOR (n:System)   REQUIRE n.name IS NOT NULL;
CREATE CONSTRAINT mel_type_nn      IF NOT EXISTS FOR (n:MelItem)  REQUIRE n.typeId IS NOT NULL;
CREATE CONSTRAINT mel_ata_nn       IF NOT EXISTS FOR (n:MelItem)  REQUIRE n.ata IS NOT NULL;
CREATE CONSTRAINT mel_installed_nn IF NOT EXISTS FOR (n:MelItem)  REQUIRE n.installed IS NOT NULL;
CREATE CONSTRAINT mel_required_nn  IF NOT EXISTS FOR (n:MelItem)  REQUIRE n.required IS NOT NULL;
CREATE CONSTRAINT mel_verif_nn     IF NOT EXISTS FOR (n:MelItem)  REQUIRE n.verification IS NOT NULL;
CREATE CONSTRAINT deferral_status_nn IF NOT EXISTS FOR (n:Deferral) REQUIRE n.status IS NOT NULL;
CREATE CONSTRAINT asset_kind_nn    IF NOT EXISTS FOR (n:Asset)    REQUIRE n.kind IS NOT NULL;
CREATE CONSTRAINT asset_path_nn    IF NOT EXISTS FOR (n:Asset)    REQUIRE n.path IS NOT NULL;
CREATE CONSTRAINT flight_date_nn   IF NOT EXISTS FOR (n:Flight)   REQUIRE n.date IS NOT NULL;
CREATE CONSTRAINT techlog_text_nn  IF NOT EXISTS FOR (n:TechLogEntry) REQUIRE n.text IS NOT NULL;

// ---------- property types ----------
CREATE CONSTRAINT mel_installed_int IF NOT EXISTS FOR (n:MelItem) REQUIRE n.installed IS :: INTEGER;
CREATE CONSTRAINT mel_required_int  IF NOT EXISTS FOR (n:MelItem) REQUIRE n.required IS :: INTEGER;
CREATE CONSTRAINT category_days_int IF NOT EXISTS FOR (n:RepairCategory) REQUIRE n.intervalDays IS :: INTEGER;

// ---------- lookup indexes ----------
CREATE INDEX system_type   IF NOT EXISTS FOR (n:System)   ON (n.typeId);
CREATE INDEX mel_type      IF NOT EXISTS FOR (n:MelItem)  ON (n.typeId);
CREATE INDEX mel_ata       IF NOT EXISTS FOR (n:MelItem)  ON (n.ata);
CREATE INDEX deferral_stat IF NOT EXISTS FOR (n:Deferral) ON (n.status);
CREATE INDEX relief_ata    IF NOT EXISTS FOR (n:Relief)   ON (n.ata);
CREATE INDEX mel_origin    IF NOT EXISTS FOR (n:MelItem)  ON (n.origin);
CREATE INDEX asset_kind    IF NOT EXISTS FOR (n:Asset)    ON (n.kind);
CREATE INDEX flight_date   IF NOT EXISTS FOR (n:Flight)   ON (n.date);

// ---------- text search (squawk -> MEL item) ----------
CREATE FULLTEXT INDEX mel_text IF NOT EXISTS FOR (n:MelItem) ON EACH [n.title, n.remarks, n.keywords];
CREATE FULLTEXT INDEX system_text IF NOT EXISTS FOR (n:System) ON EACH [n.name, n.keywords];
CREATE FULLTEXT INDEX relief_text IF NOT EXISTS FOR (n:Relief) ON EACH [n.title, n.remarks, n.variantTitle];
CREATE FULLTEXT INDEX asset_text IF NOT EXISTS FOR (n:Asset) ON EACH [n.title, n.text];
CREATE FULLTEXT INDEX techlog_text IF NOT EXISTS FOR (n:TechLogEntry) ON EACH [n.text];

// ---------- meaning search (384-dim local embeddings, see src/embeddings.ts) ----------
CREATE VECTOR INDEX relief_vec IF NOT EXISTS FOR (n:Relief) ON (n.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
CREATE VECTOR INDEX asset_vec IF NOT EXISTS FOR (n:Asset) ON (n.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
CREATE VECTOR INDEX techlog_vec IF NOT EXISTS FOR (n:TechLogEntry) ON (n.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
