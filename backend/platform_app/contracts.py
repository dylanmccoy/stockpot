"""The base models of what a client sends. It imports no platform module, so every module can use it."""

from pydantic import BaseModel, ConfigDict, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def require_all(schema):
    schema["required"] = list(schema["properties"])


class Whole(StrictModel):
    """Add to a model that replaces a saved record. It refuses a body that leaves any field out."""

    model_config = ConfigDict(json_schema_extra=require_all)

    @model_validator(mode="after")
    def every_field(self):
        missing = sorted(type(self).model_fields.keys() - self.model_fields_set)
        if missing:
            raise ValueError("Send every field. Missing: " + ", ".join(missing))
        return self
