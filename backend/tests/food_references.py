"""Every column that can hold text, and whether it can hold a food ID.

The lists behind [the food references](../../docs/platform/tickets/P13A1a.md#food-references) that a
merge follows. A reference that no list names becomes lost or wrong stock. When a test in
`test_platform_persistence_contract.py` sends you here, read the code that writes your column. Add a
column that can hold a food ID to that ticket too, with what a merge must do about it.
"""

# Columns that hold a food ID or JSON with one.
FOOD_ID = {
    "foods": "id",
    "food_aliases": "food_id",
    "food_relations": "source_id target_id",
    "food_redirects": "source_id target_id",
    "food_merges": "source_id survivor_id decisions effects",
    "food_merge_undos": "effects",
    "food_split_routes": "food_id replaces",
    "stock_settings": "target",
    "stock_balances": "food_id",
    "purchase_defaults": "food_id",
    "measurement_preferences": "food_key",
    "learning_overrides": "subject value",
    "learning_resets": "subject",
    "grocery_lists": "data",
    "shopping_items": "food_id",
    "cook_plans": "data",
    "meal_dishes": "selections component_choices",
    "import_drafts": "document",
    "conversions": "document",
    "prompt_exchanges": "validated_document draft_response",
    "revisions": "document",
    "revision_foods": "food_id",
    "cook_reviews": "snapshot checked_again",
    "cook_sessions": "snapshot",
    "meal_cook_reviews": "review",
    "grocery_meals": "dishes needs",
    "food_proposals": "frozen decision",
    "stock_changes": "food_id",
    "measurement_evidence": "payload",
    "cook_records": "result",
    "meal_cook_records": "result",
    "observations": "envelope event_key",
    "learning_runs": "result",
    "owned_jobs": "frozen_input result answer",
    "operations": "response about",
}

# Columns that hold none. A foreign key to any table but `foods` needs no entry.
NO_FOOD_ID = {
    "challenge_candidates": "id occurrence_id input_digest source_family reason parser_version state created_at",
    "challenge_decisions": (
        "id case_ids state evidence_kind evidence_id input_sha256 expected reason correction_origin decided_at"),
    "challenge_families": "id recorded_family assigned_family assigned_at",
    "conversions": "id state provenance passages warnings conflicts generated created_at updated_at",
    "cook_records": "id created_at",
    "cook_reviews": "id",
    "cook_session_checks": "scope_id kind line_id",
    "cook_session_schedules": (
        "saved_at from_at mode ready_by_at time_zone plating_minutes equipment_answers outcome solution baseline"),
    "cook_session_reports": (
        "at kind task_id undone delay_minutes added_active_minutes added_passive_minutes held_from_at held_minutes"),
    "cook_session_timers": "id label scope_id action_id step_id started_at state deadline_at",
    "cook_sessions": "id started_at touched_at state paused_at guidance",
    "evaluation_attempts": "id state result error_code error_detail finished_at",
    "evaluation_cases": "case_id frozen digest request_digest blocked",
    "evaluation_namespace_cases": "case_id entry",
    "evaluation_namespaces": "id dataset_version attachments created_at",
    "evaluation_qualification_runs": "side",
    "evaluation_qualifications": "id variable findings rationale verdict rules created_at",
    "evaluation_runs": "id kind manifest_id baseline manifest settings started_at state finished_at report error_code",
    "food_aliases": "id name normalized",
    "food_categories": "id name normalized",
    "food_merges": "id created_at",
    "food_merge_undos": "created_at",
    "food_split_routes": "kind record_id scope_id line_id",
    "food_proposals": "id occurrence_id task state digest created_at updated_at",
    "food_relations": "id kind note quantity_factor requested_unit substitute_unit",
    "foods": "name normalized form state",
    "grocery_lists": "id created_at",
    "grocery_meals": "id preview_digest meal_id name multiplier created_at",
    "households": "id",
    "household_settings": "dinner_at",
    "image_reading_decisions": "decisions accepted_at",
    "image_sources": "id media_type origin attribution category captured_at state reading_rules",
    "image_transcripts": "id text created_at updated_at",
    "import_drafts": "id created_at kind",
    "import_runs": "id version evidence",
    "import_sources": "id origin method encoding media_type captured_at category",
    "import_stage_grants": "id budget_import_id import_id task budget operation_id after payload_hash created_at",
    "import_stages": (
        "id import_id task request_key request_after client_key input_digest input_revision output_kind versions "
        "requested state problem detail external_id provider_status execution result raw_output prompt_sha256 remote_cancel "
        "lease_token created_at updated_at budget_import_id lineage_id stage_digest scope decisions"),
    "imports": "id state",
    "interface_preferences": "mode",
    "kitchen_view_preferences": "density theme",
    "join_codes": "id code_hash state",
    "learning_disabled": "id owner_id capability",
    "learning_invalidations": "observation_id event_time supersedes",
    "learning_overrides": "owner_id capability",
    "learning_resets": "owner_id capability",
    "learning_rules": "owner_id capability rule",
    "learning_runs": "id owner_id capability fingerprint",
    "learning_state": "owner_id capability",
    "meal_cook_records": "id created_at",
    "meal_cook_reviews": "id",
    "meal_cook_scopes": "scope_id",
    "meal_cook_undos": "undone_at",
    "meal_dishes": "id factor",
    "meals": "id name multiplier",
    "measurement_evidence": "id",
    "measurement_preferences": "state basis unit",
    "observations": "id operation_id",
    "operations": "operation_id payload_hash",
    "owned_job_grants": "operation_id owner_kind owner_id task extends",
    "owned_jobs": (
        "id owner_kind owner_id input_digest task state problem detail claim_token remote_id requested "
        "provider_status execution prompt_sha256"),
    "personal_display_preferences": "mode",
    "planned_meals": "id created_at planned_on slot kind scale",
    "platform_version": "version",
    "prompt_exchanges": "id state prompt_version prompt_sha256 draft_format created_at updated_at",
    "purchase_defaults": "unit state basis size",
    "recipe_diagram_layouts": "rows widths",
    "recipe_pictures": "media_type origin drawing updated_at",
    "recipe_view_overrides": "format",
    "recipe_view_preferences": "format",
    "recipe_tags": "id name normalized",
    "recipe_words": "recipe_id title ingredients steps",
    "recipes": "id",
    "revisions": "id created_at reason",
    "sessions": "token_hash",
    "shopping_items": (
        "id added_at added_from name amount unit state basis package_size requirement_ids ticked_at received_purchase_id "
        "received_at received_amount received_unit"),
    "source_blobs": "digest compressed",
    "stock_balances": "unit state basis value",
    "stock_changes": "id unit state basis mode action before_value after_value created_at reason",
    "stock_settings": "scope mode",
    "training_consents": "id manifest_id case_id state case_digest reason decided_at",
    "training_exports": "id created_at manifest_id dataset_version file_sha256 cases",
    "users": "id username password_hash",
}

# Every column that can hold the ID of a row that belongs to a food.
INDIRECT = {
    "food_relations": {
        "food_relations.id", "retired_relations.relation_id", "food_merges.decisions", "food_merges.effects", "revisions.document", "import_drafts.document", "conversions.document",
        "prompt_exchanges.validated_document", "prompt_exchanges.draft_response", "cook_reviews.snapshot", "cook_reviews.checked_again",
        "cook_records.result", "cook_sessions.snapshot", "food_proposals.frozen", "food_proposals.decision",
        "owned_jobs.frozen_input", "observations.envelope", "operations.response"},
    "stock_changes": {
        "stock_changes.id", "stock_changes.reverses_id", "stock_changes.first_id", "meal_cook_scopes.credit_change_id", "grocery_lists.data", "shopping_items.stock_change_id",
        "cook_records.result", "meal_cook_records.result", "observations.envelope", "operations.response"},
    "measurement_evidence": {
        "measurement_evidence.id", "measurement_evidence.payload", "food_merges.effects", "food_split_routes.record_id", "learning_invalidations.observation_id",
        "learning_invalidations.supersedes", "cook_reviews.snapshot", "cook_reviews.checked_again", "cook_records.result", "cook_sessions.snapshot",
        "observations.envelope", "operations.response"},
}

# What a lookup of each kind of record in a merge preview answers once a food is retired. Also in that ticket.
LOOKUP = {
    # Read as the food that stands for it now.
    "live": (
        "food category alias relationship setting balance default accounting_unit evidence manual_preference "
        "learned_preference learning_reset grocery_list shopping_item cooking_plan meal").split(),
    # Kept as written. Work that acts on it follows the redirect.
    "pinned": (
        "recipe_revision import_draft engineering_conversion prompt_exchange food_proposal cook_review cook_session "
        "meal_cook_review grocery_meal").split(),
    # Kept as written and shown with its own food.
    "historical": (
        "cook_record meal_cook_record leftover_credit stock_change saved_replies observations learning_runs "
        "background_jobs").split(),
}


def named(columns):
    """The same lists as `table.column` names."""
    return [f"{table}.{column}" for table, names in columns.items() for column in names.split()]
