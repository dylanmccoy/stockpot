import { useState, type ComponentProps } from "react";
import { stateField, typedState } from "./foodState";
import { Input } from "./parts/Field";

/** A box for the state of a food. It shows “chopped before measuring” for what the reader wrote. */
export function StateInput({
  value,
  onChange,
  ...box
}: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: string;
  onChange: (state: string) => void;
}) {
  // The letters stay as they are typed, for as long as they mean the same.
  const [typed, setTyped] = useState("");
  return (
    <Input
      {...box}
      value={typedState(typed) === value ? typed : stateField(value)}
      onChange={(e) => {
        setTyped(e.target.value);
        onChange(typedState(e.target.value));
      }}
    />
  );
}
