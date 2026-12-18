BEGIN TRANSACTION;
CREATE TABLE cook_logs (
	id INTEGER NOT NULL,
	recipe_id INTEGER,
	recipe_title VARCHAR(200) NOT NULL,
	multiplier FLOAT NOT NULL,
	deducted BOOLEAN NOT NULL,
	cooked_at DATETIME NOT NULL,
	cooked_by_id INTEGER,
	deductions JSON NOT NULL,
	PRIMARY KEY (id),
	CONSTRAINT ck_cook_logs_multiplier_positive_finite CHECK (multiplier > 0 AND multiplier < 9e999),
	FOREIGN KEY(recipe_id) REFERENCES recipes (id) ON DELETE SET NULL,
	FOREIGN KEY(cooked_by_id) REFERENCES users (id)
);
INSERT INTO "cook_logs" VALUES(1,1,'Legacy pancakes',1.0,0,'2026-12-18 07:56:27.401622',1,'[]');
INSERT INTO "cook_logs" VALUES(2,1,'Legacy pancakes',1.0,1,'2026-12-18 08:05:45.994128',1,'[{"item": "Flour", "normalized_name": "flour", "requested": 200.0, "requested_unit": "g", "deducted": 200.0, "deducted_unit": "g", "inventory_unit": "g", "before": 1000.0, "after": 800.0, "applied": true, "reason": "ok"}]');
CREATE TABLE grocery_list_items (
	id INTEGER NOT NULL,
	grocery_list_id INTEGER NOT NULL,
	item VARCHAR(200) NOT NULL,
	normalized_name VARCHAR(200) NOT NULL,
	quantity FLOAT,
	unit VARCHAR(30),
	checked BOOLEAN NOT NULL,
	checked_at DATETIME,
	submitted_at DATETIME,
	source VARCHAR(20) NOT NULL,
	nettable BOOLEAN NOT NULL,
	added_to_inventory BOOLEAN NOT NULL,
	applied_quantity FLOAT,
	applied_unit VARCHAR(30),
	PRIMARY KEY (id),
	FOREIGN KEY(grocery_list_id) REFERENCES grocery_lists (id) ON DELETE CASCADE
);
INSERT INTO "grocery_list_items" VALUES(1,1,'Butter','butter',250.0,'g',1,'2026-12-18 08:05:45.984349',NULL,'manual',1,0,NULL,NULL);
CREATE TABLE grocery_lists (
	id INTEGER NOT NULL,
	name VARCHAR(200) NOT NULL,
	status VARCHAR(20) NOT NULL,
	source_recipe_ids JSON NOT NULL,
	created_at DATETIME NOT NULL,
	created_by_id INTEGER,
	PRIMARY KEY (id),
	FOREIGN KEY(created_by_id) REFERENCES users (id)
);
INSERT INTO "grocery_lists" VALUES(1,'Groceries 2026-12-18','active','[1]','2026-12-18 07:56:27.393730',1);
CREATE TABLE inventory_items (
	id INTEGER NOT NULL,
	item VARCHAR(200) NOT NULL,
	normalized_name VARCHAR(200) NOT NULL,
	match_name VARCHAR(200) NOT NULL,
	unit_bucket VARCHAR(30) NOT NULL,
	quantity_base FLOAT NOT NULL,
	display_unit VARCHAR(30),
	updated_at DATETIME NOT NULL,
	created_by_id INTEGER,
	PRIMARY KEY (id),
	CONSTRAINT uq_inventory_match_bucket UNIQUE (match_name, unit_bucket),
	CONSTRAINT ck_inventory_quantity_base_nonneg_finite CHECK (quantity_base >= 0 AND quantity_base < 9e999),
	FOREIGN KEY(created_by_id) REFERENCES users (id)
);
INSERT INTO "inventory_items" VALUES(1,'Flour','flour','flour','mass',800.0,'g','2026-12-18 08:05:45.992797',1);
CREATE TABLE recipe_ingredients (
	id INTEGER NOT NULL,
	recipe_id INTEGER NOT NULL,
	position INTEGER NOT NULL,
	quantity FLOAT,
	unit VARCHAR(30),
	item VARCHAR(200) NOT NULL,
	note VARCHAR(200),
	normalized_name VARCHAR(200) NOT NULL,
	raw_text VARCHAR(300),
	PRIMARY KEY (id),
	FOREIGN KEY(recipe_id) REFERENCES recipes (id) ON DELETE CASCADE
);
INSERT INTO "recipe_ingredients" VALUES(1,1,0,200.0,'g','Flour',NULL,'flour',NULL);
CREATE TABLE recipes (
	id INTEGER NOT NULL,
	title VARCHAR(200) NOT NULL,
	notes TEXT NOT NULL,
	prep_time INTEGER,
	cook_time INTEGER,
	servings FLOAT,
	cuisine VARCHAR(100),
	source_url VARCHAR(500),
	photo_path VARCHAR(500),
	tags JSON NOT NULL,
	steps JSON NOT NULL,
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	created_by_id INTEGER,
	PRIMARY KEY (id),
	FOREIGN KEY(created_by_id) REFERENCES users (id)
);
INSERT INTO "recipes" VALUES(1,'Legacy pancakes','',NULL,NULL,2.0,NULL,NULL,NULL,'[]','["Mix flour."]','2026-12-18 07:56:27.358067','2026-12-18 07:56:27.358067',1);
CREATE TABLE sessions (
	id INTEGER NOT NULL,
	token VARCHAR(64) NOT NULL,
	user_id INTEGER NOT NULL,
	created_at DATETIME NOT NULL,
	last_used_at DATETIME NOT NULL,
	expires_at DATETIME NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE TABLE users (
	id INTEGER NOT NULL,
	username VARCHAR(50) NOT NULL,
	password_hash VARCHAR(255) NOT NULL,
	created_at DATETIME NOT NULL,
	PRIMARY KEY (id)
);
INSERT INTO "users" VALUES(1,'legacy-test','$argon2id$v=19$m=65536,t=3,p=4$r9sV++xXok6CD5Z91TjqGA$KatpP/U8qB82ljlEdyAHchTvS62YzWWgLaXmoljuuJ4','2026-12-18 07:56:27.343713');
CREATE UNIQUE INDEX uq_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX ix_sessions_token ON sessions (token);
CREATE INDEX ix_inventory_items_match_name ON inventory_items (match_name);
CREATE INDEX ix_inventory_items_normalized_name ON inventory_items (normalized_name);
CREATE INDEX ix_recipe_ingredients_recipe_position ON recipe_ingredients (recipe_id, position);
CREATE INDEX ix_recipe_ingredients_normalized_name ON recipe_ingredients (normalized_name);
CREATE INDEX ix_grocery_list_items_normalized_name ON grocery_list_items (normalized_name);
COMMIT;
