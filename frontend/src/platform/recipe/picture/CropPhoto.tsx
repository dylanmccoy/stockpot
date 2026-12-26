import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { percent } from "../../images/image";
import { Button } from "../../parts/Button";
import {
  fits,
  heightOf,
  mostNarrow,
  mostWide,
  move,
  resize,
  turned,
  type Crop,
} from "./crop";
import { turn, type Cropped } from "./photoFile";

/** How far an arrow key moves the photo, as a part of the frame. */
const STEP = 0.05;
/** How much larger one press makes the photo. */
const ZOOM = 1.25;
const ARROWS: Record<string, [right: number, down: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The photo behind a frame of 16:9, which shows exactly what the recipe keeps. The photo moves and
 * grows, and the frame stays.
 */
export function CropPhoto({
  value,
  still,
  onChange,
}: {
  value: Cropped;
  /** It is being saved, so it stays as it is. */
  still: boolean;
  onChange: (next: Cropped) => void;
}) {
  const { photo, turns, crop } = value;
  const size = turned(photo.size, turns);
  const about = useId();
  const frame = useRef<HTMLDivElement>(null);
  // Several moves can come before the next render.
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => frame.current?.focus(), []);

  const change = (next: (crop: Crop) => Crop) => {
    if (still) return;
    latest.current = { ...latest.current, crop: next(latest.current.crop) };
    onChange(latest.current);
  };
  /** By parts of the frame. The crop goes the other way than the photo. */
  const shift = (right: number, down: number) =>
    change((crop) =>
      move(crop, size, -right * crop.width, -down * heightOf(crop)),
    );
  const zoom = (by: number) =>
    change((crop) => resize(crop, size, crop.width / by));

  /** Where each finger, or the mouse, was last. */
  const held = useRef(new Map<number, { x: number; y: number }>());
  const apart = () => {
    const [one, other] = [...held.current.values()];
    return Math.hypot(one.x - other.x, one.y - other.y);
  };
  function grab(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const before = held.current.get(event.pointerId);
    if (!before) return;
    const at = { x: event.clientX, y: event.clientY };
    const box = event.currentTarget;
    const two = held.current.size === 2;
    const was = two ? apart() : 0;
    held.current.set(event.pointerId, at);
    if (two) {
      if (was > 0 && apart() > 0) zoom(apart() / was);
    } else if (held.current.size === 1)
      shift(
        (at.x - before.x) / box.clientWidth,
        (at.y - before.y) / box.clientHeight,
      );
  }
  const release = (event: PointerEvent<HTMLDivElement>) =>
    held.current.delete(event.pointerId);
  function press(event: KeyboardEvent) {
    const arrow = ARROWS[event.key];
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (arrow) shift(arrow[0] * STEP, arrow[1] * STEP);
    else if (event.key === "+" || event.key === "=") zoom(ZOOM);
    else if (event.key === "-") zoom(1 / ZOOM);
    else return;
    // The sheet would scroll.
    event.preventDefault();
  }

  const large = mostNarrow(crop);
  const small = mostWide(crop, size);
  const turnable = fits(turned(size, 1));
  const limits = [
    small && "The photo fills the frame, so it cannot get smaller.",
    large && "Any larger and the photo would look blurred.",
    !turnable && "Turned, this photo is too narrow for the frame.",
  ].filter(Boolean);
  const button = (
    name: string,
    sign: string,
    off: boolean,
    onClick: () => void,
  ) => (
    <Button
      disabled={off || still}
      focusableWhenDisabled
      aria-describedby={off ? about + "limits" : undefined}
      onClick={onClick}
    >
      <span aria-hidden="true">{sign}</span> {name}
    </Button>
  );
  return (
    <div className="grid gap-3">
      <div
        ref={frame}
        // The arrow keys go to the photo, also while a screen reader is on.
        role="application"
        aria-label="The part of the photo that is kept"
        aria-describedby={about + "keys"}
        tabIndex={0}
        className="relative aspect-16/9 touch-none overflow-hidden rounded-lg bg-soft select-none"
        onPointerDown={grab}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={press}
      >
        <div
          className="absolute"
          style={{
            width: percent(size.width / crop.width),
            height: percent(size.height / heightOf(crop)),
            left: percent(-crop.left / crop.width),
            top: percent(-crop.top / heightOf(crop)),
          }}
        >
          <img
            src={photo.url}
            alt=""
            draggable={false}
            className="pointer-events-none absolute top-1/2 left-1/2 max-w-none bg-paper"
            style={{
              width: percent(photo.size.width / size.width),
              height: percent(photo.size.height / size.height),
              transform: `translate(-50%, -50%) rotate(${turns * 90}deg)`,
            }}
          />
        </div>
      </div>
      <p id={about + "keys"} className="text-sm text-quiet">
        Drag the photo until the frame shows what you want to keep. With a
        keyboard, the arrow keys move it, and + and − make it larger and
        smaller.
      </p>
      <div className="flex flex-wrap gap-2">
        {button("Smaller", "−", small, () => zoom(1 / ZOOM))}
        {button("Larger", "+", large, () => zoom(ZOOM))}
        {button("Turn", "↻", !turnable, () => onChange(turn(value)))}
      </div>
      {limits.length > 0 && (
        <p id={about + "limits"} className="text-sm text-quiet">
          {limits.join(" ")}
        </p>
      )}
    </div>
  );
}
