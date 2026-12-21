BEGIN TRANSACTION;
CREATE TABLE catalog_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id,operation_id)
    );
CREATE TABLE cook_plans (
        actor_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        version INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(actor_id, recipe_id)
    );
CREATE TABLE cook_records (
        id TEXT PRIMARY KEY, review_id TEXT NOT NULL UNIQUE REFERENCES cook_reviews(id),
        actor_id TEXT NOT NULL REFERENCES users(id), household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id), revision_id TEXT NOT NULL REFERENCES revisions(id),
        created_at TEXT NOT NULL, result TEXT NOT NULL);
CREATE TABLE cook_reviews (
        id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users(id),
        household_id TEXT NOT NULL REFERENCES households(id), recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id), snapshot TEXT NOT NULL);
CREATE TABLE food_aliases (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        food_id TEXT NOT NULL REFERENCES foods(id), name TEXT NOT NULL, normalized TEXT NOT NULL
    );
INSERT INTO "food_aliases" VALUES('alias:scallions',NULL,'food:green-onion','scallions','scallions');
INSERT INTO "food_aliases" VALUES('alias:scallion',NULL,'food:green-onion','scallion','scallion');
INSERT INTO "food_aliases" VALUES('alias:spring onion',NULL,'food:green-onion','spring onion','spring onion');
INSERT INTO "food_aliases" VALUES('alias:garlic cloves',NULL,'food:garlic','garlic cloves','garlic cloves');
CREATE TABLE food_categories (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL
    );
INSERT INTO "food_categories" VALUES('category:produce',NULL,'Produce','produce');
INSERT INTO "food_categories" VALUES('category:pantry',NULL,'Pantry','pantry');
INSERT INTO "food_categories" VALUES('category:dairy',NULL,'Dairy','dairy');
INSERT INTO "food_categories" VALUES('category:herbs',NULL,'Herbs and spices','herbs and spices');
INSERT INTO "food_categories" VALUES('category:protein',NULL,'Protein','protein');
CREATE TABLE food_relations (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        source_id TEXT NOT NULL REFERENCES foods(id), target_id TEXT NOT NULL REFERENCES foods(id),
        kind TEXT NOT NULL CHECK(kind IN ('satisfies','substitute')),
        note TEXT NOT NULL, quantity_factor TEXT, requested_unit TEXT, substitute_unit TEXT, CHECK(source_id <> target_id)
    );
INSERT INTO "food_relations" VALUES('relation:yellow-onion',NULL,'food:yellow-onion','food:onion','satisfies','Curated specific-to-generic relationship',NULL,NULL,NULL);
INSERT INTO "food_relations" VALUES('relation:red-onion',NULL,'food:red-onion','food:onion','satisfies','Curated specific-to-generic relationship',NULL,NULL,NULL);
INSERT INTO "food_relations" VALUES('relation:unsalted-butter',NULL,'food:unsalted-butter','food:butter','satisfies','Curated specific-to-generic relationship',NULL,NULL,NULL);
INSERT INTO "food_relations" VALUES('relation:all-purpose-flour',NULL,'food:all-purpose-flour','food:flour','satisfies','Curated specific-to-generic relationship',NULL,NULL,NULL);
INSERT INTO "food_relations" VALUES('relation:heavy-cream',NULL,'food:heavy-cream','food:cream','satisfies','Curated specific-to-generic relationship',NULL,NULL,NULL);
CREATE TABLE foods (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL, form TEXT NOT NULL,
        category_id TEXT REFERENCES food_categories(id),
        status TEXT NOT NULL CHECK(status IN ('curated','draft','approved'))
    );
INSERT INTO "foods" VALUES('food:garlic',NULL,'Garlic','garlic','fresh','category:produce','curated');
INSERT INTO "foods" VALUES('food:garlic-powder',NULL,'Garlic powder','garlic powder','dried ground','category:herbs','curated');
INSERT INTO "foods" VALUES('food:jarred-garlic',NULL,'Jarred minced garlic','jarred minced garlic','preserved minced','category:produce','curated');
INSERT INTO "foods" VALUES('food:onion',NULL,'Onion','onion','fresh','category:produce','curated');
INSERT INTO "foods" VALUES('food:yellow-onion',NULL,'Yellow onion','yellow onion','fresh','category:produce','curated');
INSERT INTO "foods" VALUES('food:red-onion',NULL,'Red onion','red onion','fresh','category:produce','curated');
INSERT INTO "foods" VALUES('food:green-onion',NULL,'Green onion','green onion','fresh','category:produce','curated');
INSERT INTO "foods" VALUES('food:butter',NULL,'Butter','butter','','category:dairy','curated');
INSERT INTO "foods" VALUES('food:unsalted-butter',NULL,'Unsalted butter','unsalted butter','','category:dairy','curated');
INSERT INTO "foods" VALUES('food:salt',NULL,'Salt','salt','','category:pantry','curated');
INSERT INTO "foods" VALUES('food:pepper',NULL,'Black pepper','black pepper','ground','category:herbs','curated');
INSERT INTO "foods" VALUES('food:cream',NULL,'Cream','cream','','category:dairy','curated');
INSERT INTO "foods" VALUES('food:heavy-cream',NULL,'Heavy cream','heavy cream','','category:dairy','curated');
INSERT INTO "foods" VALUES('food:flour',NULL,'Wheat flour','wheat flour','','category:pantry','curated');
INSERT INTO "foods" VALUES('food:all-purpose-flour',NULL,'All-purpose flour','all-purpose flour','','category:pantry','curated');
INSERT INTO "foods" VALUES('food:milk',NULL,'Milk','milk','','category:dairy','curated');
INSERT INTO "foods" VALUES('food:olive-oil',NULL,'Olive oil','olive oil','','category:pantry','curated');
INSERT INTO "foods" VALUES('food:cumin',NULL,'Cumin','cumin','','category:herbs','curated');
INSERT INTO "foods" VALUES('food:coriander',NULL,'Coriander','coriander','','category:herbs','curated');
INSERT INTO "foods" VALUES('food:tap-water',NULL,'Tap water','tap water','',NULL,'curated');
CREATE TABLE grocery_lists (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id), recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id), plan_version INTEGER NOT NULL,
        version INTEGER NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(actor_id,recipe_id,plan_version));
CREATE TABLE grocery_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, list_id TEXT,
        PRIMARY KEY(actor_id,operation_id));
CREATE TABLE household_measurement_settings (
        household_id TEXT PRIMARY KEY REFERENCES households(id),
        trusted_estimates INTEGER NOT NULL CHECK(trusted_estimates IN (0,1))
    );
CREATE TABLE households (
        id TEXT PRIMARY KEY NOT NULL
    );
INSERT INTO "households" VALUES('5e6a8e32-c43f-4677-b623-14469445a45f');
CREATE TABLE import_drafts (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        parent_id TEXT REFERENCES import_drafts(id), document TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
        kind TEXT NOT NULL
    );
CREATE TABLE import_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    );
CREATE TABLE import_runs (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        version TEXT NOT NULL, evidence TEXT NOT NULL
    );
CREATE TABLE import_sources (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL,
        digest TEXT NOT NULL, origin TEXT, method TEXT NOT NULL, encoding TEXT NOT NULL, media_type TEXT NOT NULL,
        captured_at TEXT NOT NULL, category TEXT NOT NULL,
        FOREIGN KEY(household_id, digest) REFERENCES source_blobs(household_id, digest)
    );
CREATE TABLE import_stages (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        import_id TEXT NOT NULL,
        task TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        request_key TEXT NOT NULL,
        request_after TEXT,
        client_key TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        input_revision TEXT NOT NULL,
        output_kind TEXT NOT NULL,
        versions TEXT NOT NULL,
        requested TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'waiting', 'submitted', 'complete',
            'failed', 'skipped', 'cancelled', 'needs_attention')),
        problem TEXT,
        detail TEXT,
        external_id TEXT,
        provider_status TEXT,
        execution TEXT,
        result TEXT,
        raw_output TEXT,
        remote_cancel TEXT CHECK (remote_cancel IN ('requested', 'confirmed', 'unconfirmed')),
        backoff INTEGER NOT NULL DEFAULT 0,
        next_at REAL NOT NULL,
        lease_token TEXT,
        lease_until REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(actor_id, request_key)
    );
CREATE TABLE imports (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id),
        source_id TEXT NOT NULL REFERENCES import_sources(id), state TEXT NOT NULL,
        head_id TEXT REFERENCES import_drafts(id), recipe_id TEXT REFERENCES recipes(id)
    );
CREATE TABLE learning_disabled (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        owner_id TEXT NOT NULL, capability TEXT NOT NULL,
        start_sequence INTEGER NOT NULL, end_sequence INTEGER
    );
CREATE TABLE learning_invalidations (
        household_id TEXT NOT NULL REFERENCES households(id), observation_id TEXT PRIMARY KEY,
        sequence INTEGER NOT NULL, event_time TEXT NOT NULL, supersedes TEXT NOT NULL
    );
CREATE TABLE learning_observation_order (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id TEXT NOT NULL UNIQUE REFERENCES observations(id) ON DELETE CASCADE
    );
INSERT INTO "learning_observation_order" VALUES(1,'08a879f6-c2ea-4254-9ec6-7ada017740e2');
INSERT INTO "learning_observation_order" VALUES(2,'a14af59c-a12d-486f-9ea7-f612058341a9');
INSERT INTO "learning_observation_order" VALUES(3,'60113874-9642-42c3-8dd8-072115ff915a');
CREATE TABLE learning_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id,operation_id)
    );
CREATE TABLE learning_overrides (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, subject TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,subject)
    );
CREATE TABLE learning_resets (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, subject TEXT NOT NULL, cutoff INTEGER NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,subject)
    );
CREATE TABLE learning_rules (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, version INTEGER NOT NULL, rule TEXT NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,version)
    );
CREATE TABLE learning_runs (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        owner_id TEXT NOT NULL, capability TEXT NOT NULL, version INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, result TEXT NOT NULL
    );
CREATE TABLE learning_state (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, active_version INTEGER NOT NULL, enabled INTEGER NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability)
    );
CREATE TABLE lifecycle_operations (actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL, payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id, operation_id));
CREATE TABLE measurement_evidence (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        payload TEXT NOT NULL
    );
CREATE TABLE measurement_preferences (
        household_id TEXT NOT NULL REFERENCES households(id),
        food_key TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL,
        unit TEXT NOT NULL, PRIMARY KEY(household_id, food_key, state, basis)
    );
CREATE TABLE observations (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        event_key TEXT NOT NULL,
        envelope TEXT NOT NULL,
        UNIQUE(actor_id, operation_id, event_key)
    );
INSERT INTO "observations" VALUES('08a879f6-c2ea-4254-9ec6-7ada017740e2','5e6a8e32-c43f-4677-b623-14469445a45f','c7354a68-80e1-4d7b-81dc-a83bdd5f010b','plain','recipe.saved','{"version":1,"actor_id":"c7354a68-80e1-4d7b-81dc-a83bdd5f010b","household_id":"5e6a8e32-c43f-4677-b623-14469445a45f","time":"2026-12-20T18:50:38.098827Z","action":"recipe.saved","source":"1dec30f7-e568-455a-83de-d06d95d3227b","revision":"fc1c0025-9f47-4e41-9deb-306d2e018ec7","suggestion":null,"alternatives":null,"result":"created","context":null,"choice":"deliberate"}');
INSERT INTO "observations" VALUES('a14af59c-a12d-486f-9ea7-f612058341a9','5e6a8e32-c43f-4677-b623-14469445a45f','c7354a68-80e1-4d7b-81dc-a83bdd5f010b','graph','recipe.saved','{"version":1,"actor_id":"c7354a68-80e1-4d7b-81dc-a83bdd5f010b","household_id":"5e6a8e32-c43f-4677-b623-14469445a45f","time":"2026-12-20T18:50:38.106454Z","action":"recipe.saved","source":"11bf5900-7801-4747-9e52-48deaccc5ade","revision":"c5d26f86-7f18-45fe-b0f1-213db7b429fb","suggestion":null,"alternatives":null,"result":"created","context":null,"choice":"deliberate"}');
INSERT INTO "observations" VALUES('60113874-9642-42c3-8dd8-072115ff915a','5e6a8e32-c43f-4677-b623-14469445a45f','c7354a68-80e1-4d7b-81dc-a83bdd5f010b','second','recipe.saved','{"version":1,"actor_id":"c7354a68-80e1-4d7b-81dc-a83bdd5f010b","household_id":"5e6a8e32-c43f-4677-b623-14469445a45f","time":"2026-12-20T18:50:38.112751Z","action":"recipe.saved","source":"11bf5900-7801-4747-9e52-48deaccc5ade","revision":"d6f84751-236e-4263-a0d6-830ac6a9a016","suggestion":null,"alternatives":null,"result":"edited","context":null,"choice":"deliberate"}');
CREATE TABLE operations (
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    );
INSERT INTO "operations" VALUES('c7354a68-80e1-4d7b-81dc-a83bdd5f010b','plain','8efa87578bc9d814bd9e0645c950ea651da2ecfc8e001cbc7a9782607beb62c4','{"document":{"convention":null,"ingredient_groups":[],"ingredients":[{"group":null,"id":"2f20fe7c-185c-4299-89ec-6a3e7df045d0","text":"2 slices bread","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"ea8c44cb-3c62-4d92-9279-6a687581bddf","optional":false,"text":"Toast."}],"title":"Legacy toast","version":1},"id":"1dec30f7-e568-455a-83de-d06d95d3227b","number":1,"revision_id":"fc1c0025-9f47-4e41-9deb-306d2e018ec7"}');
INSERT INTO "operations" VALUES('c7354a68-80e1-4d7b-81dc-a83bdd5f010b','graph','bca8ed4d8cb9516320c126dc85f58e655bc9f154ad0435a0e5a2284bef6b4b0a','{"document":{"convention":null,"engineering":{"actions":[{"id":"a","inputs":[{"remainder":false,"scale_mode":"proportional","source":"ingredient","source_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92"}],"label":"Mix","optional":false,"outputs":[],"prerequisites":[],"step_id":"fb2664c4-74c0-422e-8c99-8117064ccbef"}],"complete":true,"totals":[{"ingredient_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","quantity":"100","unit":"g"}]},"ingredient_groups":[],"ingredients":[{"group":null,"id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","text":"100 g flour","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"fb2664c4-74c0-422e-8c99-8117064ccbef","optional":false,"text":"Mix flour."}],"title":"Legacy pancakes","version":1},"id":"11bf5900-7801-4747-9e52-48deaccc5ade","number":1,"revision_id":"c5d26f86-7f18-45fe-b0f1-213db7b429fb"}');
INSERT INTO "operations" VALUES('c7354a68-80e1-4d7b-81dc-a83bdd5f010b','second','4b752b1014f471451e86fc80f0900d494ae46eb03fdca6e5014e181585e96866','{"document":{"convention":null,"engineering":{"actions":[{"id":"a","inputs":[{"remainder":false,"scale_mode":"proportional","source":"ingredient","source_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92"}],"label":"Mix","optional":false,"outputs":[],"prerequisites":[],"step_id":"fb2664c4-74c0-422e-8c99-8117064ccbef"}],"complete":true,"totals":[{"ingredient_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","quantity":"100","unit":"g"}]},"ingredient_groups":[],"ingredients":[{"group":null,"id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","text":"100 g flour","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"fb2664c4-74c0-422e-8c99-8117064ccbef","optional":false,"text":"Mix flour."}],"title":"Legacy pancakes, thinner","version":1},"id":"11bf5900-7801-4747-9e52-48deaccc5ade","number":2,"revision_id":"d6f84751-236e-4263-a0d6-830ac6a9a016"}');
CREATE TABLE personal_display_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        mode TEXT NOT NULL CHECK(mode IN ('original','metric','us','weight_first'))
    );
CREATE TABLE platform_version (version INTEGER NOT NULL);
INSERT INTO "platform_version" VALUES(14);
CREATE TABLE prompt_exchanges (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        base_revision TEXT NOT NULL REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        state TEXT NOT NULL CHECK (state IN ('exported', 'validated', 'approved', 'rejected', 'cancelled')),
        prompt_version TEXT NOT NULL,
        prompt_sha256 TEXT NOT NULL,
        redaction_count INTEGER NOT NULL,
        draft_response TEXT,
        draft_format TEXT,
        validated_document TEXT,
        applied_revision TEXT REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
CREATE TABLE purchase_defaults (
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, size TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY(household_id,food_id,unit,state,basis));
CREATE TABLE purge_authorizations (recipe_id TEXT PRIMARY KEY REFERENCES recipes(id));
CREATE TABLE recipes (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        head_id TEXT REFERENCES revisions(id)
    , archived INTEGER NOT NULL DEFAULT 0, source_revision_id TEXT REFERENCES revisions(id));
INSERT INTO "recipes" VALUES('1dec30f7-e568-455a-83de-d06d95d3227b','5e6a8e32-c43f-4677-b623-14469445a45f','fc1c0025-9f47-4e41-9deb-306d2e018ec7',0,NULL);
INSERT INTO "recipes" VALUES('11bf5900-7801-4747-9e52-48deaccc5ade','5e6a8e32-c43f-4677-b623-14469445a45f','d6f84751-236e-4263-a0d6-830ac6a9a016',0,NULL);
CREATE TABLE revisions (
        id TEXT PRIMARY KEY NOT NULL,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        number INTEGER NOT NULL,
        parent_id TEXT REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        document TEXT NOT NULL, reason TEXT,
        UNIQUE(recipe_id, number)
    );
INSERT INTO "revisions" VALUES('fc1c0025-9f47-4e41-9deb-306d2e018ec7','1dec30f7-e568-455a-83de-d06d95d3227b',1,NULL,'c7354a68-80e1-4d7b-81dc-a83bdd5f010b','2026-12-20T18:50:38.098827+00:00','{"convention":null,"ingredient_groups":[],"ingredients":[{"group":null,"id":"2f20fe7c-185c-4299-89ec-6a3e7df045d0","text":"2 slices bread","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"ea8c44cb-3c62-4d92-9279-6a687581bddf","optional":false,"text":"Toast."}],"title":"Legacy toast","version":1}',NULL);
INSERT INTO "revisions" VALUES('c5d26f86-7f18-45fe-b0f1-213db7b429fb','11bf5900-7801-4747-9e52-48deaccc5ade',1,NULL,'c7354a68-80e1-4d7b-81dc-a83bdd5f010b','2026-12-20T18:50:38.106454+00:00','{"convention":null,"engineering":{"actions":[{"id":"a","inputs":[{"remainder":false,"scale_mode":"proportional","source":"ingredient","source_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92"}],"label":"Mix","optional":false,"outputs":[],"prerequisites":[],"step_id":"fb2664c4-74c0-422e-8c99-8117064ccbef"}],"complete":true,"totals":[{"ingredient_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","quantity":"100","unit":"g"}]},"ingredient_groups":[],"ingredients":[{"group":null,"id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","text":"100 g flour","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"fb2664c4-74c0-422e-8c99-8117064ccbef","optional":false,"text":"Mix flour."}],"title":"Legacy pancakes","version":1}',NULL);
INSERT INTO "revisions" VALUES('d6f84751-236e-4263-a0d6-830ac6a9a016','11bf5900-7801-4747-9e52-48deaccc5ade',2,'c5d26f86-7f18-45fe-b0f1-213db7b429fb','c7354a68-80e1-4d7b-81dc-a83bdd5f010b','2026-12-20T18:50:38.112751+00:00','{"convention":null,"engineering":{"actions":[{"id":"a","inputs":[{"remainder":false,"scale_mode":"proportional","source":"ingredient","source_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92"}],"label":"Mix","optional":false,"outputs":[],"prerequisites":[],"step_id":"fb2664c4-74c0-422e-8c99-8117064ccbef"}],"complete":true,"totals":[{"ingredient_id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","quantity":"100","unit":"g"}]},"ingredient_groups":[],"ingredients":[{"group":null,"id":"63b3ba3c-9104-41c6-9f09-3a283eec7a92","text":"100 g flour","unresolved":false}],"instruction_groups":[],"steps":[{"group":null,"id":"fb2664c4-74c0-422e-8c99-8117064ccbef","optional":false,"text":"Mix flour."}],"title":"Legacy pancakes, thinner","version":1}',NULL);
CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        expires_at INTEGER NOT NULL
    );
CREATE TABLE source_blobs (
        household_id TEXT NOT NULL REFERENCES households(id),
        digest TEXT NOT NULL, compressed BLOB NOT NULL, byte_size INTEGER NOT NULL,
        PRIMARY KEY(household_id, digest)
    );
CREATE TABLE stock_balances (
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, value TEXT NOT NULL,
        estimated INTEGER NOT NULL, version INTEGER NOT NULL, stale INTEGER NOT NULL,
        PRIMARY KEY(household_id,food_id,unit,state,basis));
CREATE TABLE stock_changes (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, mode TEXT NOT NULL,
        action TEXT NOT NULL, before_value TEXT NOT NULL, after_value TEXT NOT NULL,
        before_estimated INTEGER NOT NULL, estimated INTEGER NOT NULL, version INTEGER NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, reason TEXT NOT NULL,
        reverses_id TEXT UNIQUE REFERENCES stock_changes(id));
CREATE TABLE stock_operations (actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL, payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(actor_id,operation_id));
CREATE TABLE stock_settings (
        household_id TEXT NOT NULL REFERENCES households(id), scope TEXT NOT NULL CHECK(scope IN ('food','category')),
        target TEXT NOT NULL, mode TEXT CHECK(mode IN ('quantity','presence','always','untracked')),
        version INTEGER NOT NULL, PRIMARY KEY(household_id,scope,target));
CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL
    );
INSERT INTO "users" VALUES('c7354a68-80e1-4d7b-81dc-a83bdd5f010b','5e6a8e32-c43f-4677-b623-14469445a45f','legacy-test','$argon2id$v=19$m=65536,t=3,p=4$xAHeGX8L8FVBKRKdXHTpOQ$T1OSLecgGpaeTdb/ntYoIBANHzxSQNr0dA+31n2U9Z0');
CREATE TRIGGER immutable_revision_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END;
CREATE TRIGGER immutable_import_draft_update BEFORE UPDATE ON import_drafts BEGIN SELECT RAISE(ABORT, 'Draft revisions are immutable'); END;
CREATE TRIGGER immutable_revision_delete BEFORE DELETE ON revisions
       WHEN NOT EXISTS (SELECT 1 FROM purge_authorizations WHERE recipe_id = OLD.recipe_id)
       BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END;
CREATE UNIQUE INDEX category_scope_name ON food_categories(COALESCE(household_id,''),normalized);
CREATE UNIQUE INDEX food_scope_name_form ON foods(COALESCE(household_id,''),normalized,form);
CREATE UNIQUE INDEX alias_scope_name ON food_aliases(COALESCE(household_id,''),normalized);
CREATE UNIQUE INDEX relation_scope ON food_relations(COALESCE(household_id,''),source_id,target_id,kind);
CREATE TRIGGER immutable_measurement_update BEFORE UPDATE ON measurement_evidence
       BEGIN SELECT RAISE(ABORT, 'Evidence is immutable'); END;
CREATE TRIGGER immutable_measurement_delete BEFORE DELETE ON measurement_evidence
       BEGIN SELECT RAISE(ABORT, 'Evidence is immutable'); END;
CREATE TRIGGER immutable_stock_update BEFORE UPDATE ON stock_changes
        BEGIN SELECT RAISE(ABORT,'Stock history is immutable'); END;
CREATE TRIGGER immutable_stock_delete BEFORE DELETE ON stock_changes
        BEGIN SELECT RAISE(ABORT,'Stock history is immutable'); END;
CREATE TRIGGER immutable_cook_record_update BEFORE UPDATE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END;
CREATE TRIGGER immutable_cook_record_delete BEFORE DELETE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END;
CREATE INDEX import_stages_due ON import_stages(next_at);
CREATE INDEX import_stages_import ON import_stages(import_id, task);
CREATE TRIGGER order_learning_observation AFTER INSERT ON observations BEGIN
        INSERT INTO learning_observation_order(observation_id) VALUES (NEW.id); END;
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('learning_observation_order',3);
COMMIT;
