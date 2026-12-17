"""Keep snapshot references within the resolved set of cooking steps."""


def prune_snapshot_actions(step_ids, actions):
    visible = set(step_ids)
    result = []
    for action in actions:
        if action is None:
            result.append(None)
            continue
        action = dict(action)
        action["input_step_ids"] = [i for i in action["input_step_ids"] if i in visible]
        action["prerequisite_step_ids"] = [
            i for i in action["prerequisite_step_ids"] if i in visible
        ]
        action["allocations"] = [
            allocation for allocation in action["allocations"]
            if allocation["source"] != "result" or allocation["source_id"] in visible
        ]
        result.append(action)
    return result
