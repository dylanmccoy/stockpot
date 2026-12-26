import { useState, type ReactNode } from "react";
import { Band } from "../parts/Band";
import { Bar, Level } from "../parts/Bar";
import { Button, buttonLook } from "../parts/Button";
import { Card, CardButton, CardLink, type Tone } from "../parts/Card";
import { Checkbox } from "../parts/Checkbox";
import { Chip, Chips } from "../parts/Chip";
import { Close, Dialog, Sheet } from "../parts/Dialog";
import { AmountInput, Input, Select, TextArea } from "../parts/Field";
import { Menu, MenuItem } from "../parts/Menu";
import { More } from "../parts/More";
import { Radio } from "../parts/Radio";
import { Problem, Section } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import { TabList, TabPanel, Tabs } from "../parts/Tabs";
import { Tag } from "../parts/Tag";
import { say } from "../parts/Toast";

const TONES: Tone[] = [
  "plain",
  "notice",
  "good",
  "bad",
  "peach",
  "yellow",
  "rose",
  "blue",
  "green",
  "sand",
  "pink",
  "amber",
];

const QUIET: Tone[] = ["plain", "notice", "good", "bad"];

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="grid gap-3">
      <h2 className="text-xl font-bold">{name}</h2>
      {children}
    </section>
  );
}

const Row = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-3">{children}</div>
);

export function AllParts() {
  const [on, setOn] = useState(true);
  const [amount, setAmount] = useState("1/3");
  const [saving, setSaving] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [undone, setUndone] = useState(0);
  const [failed, setFailed] = useState(false);
  return (
    <div data-ui className="flex min-h-dvh flex-col">
      <Band title="Parts">
        <div className="grid gap-1">
          <p>
            Every part, and two screens made of them:{" "}
            <a
              data-ui
              href="?page=recipes"
              className={buttonLook({ look: "inline" })}
            >
              a list
            </a>
            ,{" "}
            <a
              data-ui
              href="?page=recipe"
              className={buttonLook({ look: "inline" })}
            >
              a recipe
            </a>{" "}
            and{" "}
            <a
              data-ui
              href="?page=photo"
              className={buttonLook({ look: "inline" })}
            >
              one with a photo
            </a>
            .
          </p>
          <p className="text-sm font-semibold text-accent-strong">
            Small accent text on the band
          </p>
        </div>
      </Band>
      <main className="mx-auto grid w-full max-w-page flex-1 content-start gap-10 px-4 py-6 md:px-6">
        <Part name="Button">
          <Row>
            <Button look="main">Cook</Button>
            <Button>Edit</Button>
            <Button look="main" size="field">
              Beside a box
            </Button>
            <Button look="main" size="big">
              Put in stock
            </Button>
            <Button look="danger">Delete</Button>
            <Button look="bare" icon aria-label="Fewer">
              −
            </Button>
            <Button disabled>Unavailable</Button>
            <Button
              look="main"
              busy={saving && "Saving…"}
              onClick={() => setSaving(true)}
            >
              Save
            </Button>
          </Row>
          <p>
            Simmer for <Button look="inline">5 minutes</Button>, then rest.
          </p>
        </Part>
        <Part name="Input">
          <Input label="Name" hint="As you would say it" />
          <Input label="Link" defaultValue="soup" error="Start with https://" />
          <Input label="Closed" disabled value="Nothing to change" readOnly />
        </Part>
        <Part name="Text area">
          <TextArea label="What you saw" defaultValue="It ran over." />
        </Part>
        <Part name="Amount input">
          <AmountInput
            label="Milk, in cups"
            value={amount}
            unit="cup"
            onEdit={setAmount}
          />
          <p>
            Exactly <output>{amount}</output>
          </p>
        </Part>
        <Part name="Select">
          <Select label="Unit" className="max-w-dialog">
            <option>grams</option>
            <option>cups</option>
          </Select>
        </Part>
        <Part name="Checkbox">
          <Checkbox defaultChecked>Butter</Checkbox>
          <Checkbox>Flour</Checkbox>
          <Checkbox row>
            <span className="block text-lg font-bold">3 lemons</span>
            <span className="block text-sm text-quiet">Lemon spaghetti</span>
          </Checkbox>
          <Checkbox disabled>Sold out</Checkbox>
        </Part>
        <Part name="Radio">
          <fieldset>
            <legend>Which size stays?</legend>
            <Radio name="size" defaultChecked>
              500 g
            </Radio>
            <Radio name="size">1 kg</Radio>
            <Radio name="size" disabled>
              Sold out
            </Radio>
          </fieldset>
        </Part>
        <Part name="Chip">
          <Chips label="Show">
            <Chip chosen={on} onClick={() => setOn(true)}>
              All 8
            </Chip>
            <Chip chosen={!on} onClick={() => setOn(false)}>
              Can make now 3
            </Chip>
            <Chip chosen={false} disabled>
              30 min or less 0
            </Chip>
          </Chips>
        </Part>
        <Part name="Card">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {TONES.map((tone) => (
              <Card key={tone} tone={tone} className="p-3">
                <b className="font-bold">{tone}</b>
                {/* Quieter words are too faint on the recipe colors. */}
                {QUIET.includes(tone) && (
                  <p className="text-sm text-quiet">Quieter words</p>
                )}
                <p className="text-sm font-semibold text-good">Good</p>
              </Card>
            ))}
            <Card opens tone="peach" className="p-3">
              <Row>
                {" "}
                <CardLink href="?page=recipe">Opens a recipe</CardLink>
                <Button onClick={() => say("Added")}>Add</Button>
              </Row>{" "}
            </Card>
            <Card opens className="p-3">
              <CardButton onClick={() => say("Opened")}>
                Opens in place
              </CardButton>
            </Card>
          </div>
        </Part>
        <Part name="Section">
          <Section title="Dinner time">
            <p>When your household usually eats.</p>
            <Problem>The time could not be saved.</Problem>
          </Section>
        </Part>
        <Part name="Tag">
          <Row>
            <Tag strong>Draft</Tag>
            <Tag>Starter food</Tag>
          </Row>
        </Part>
        <Part name="More">
          <More title="Nothing to choose yet" off />
          <More title="Stock history">
            <p>100 g more, on Monday</p>
          </More>
        </Part>
        <Part name="Tabs">
          <Tabs defaultValue="recipe">
            <TabList
              label="View"
              tabs={[
                { value: "recipe", name: "Recipe" },
                { value: "diagram", name: "Diagram" },
                { value: "notes", name: "Notes" },
              ]}
            />
            <TabPanel value="recipe">Ingredients and steps</TabPanel>
            <TabPanel value="diagram">Lanes</TabPanel>
            <TabPanel value="notes">What was said last time</TabPanel>
          </Tabs>
        </Part>
        <Part name="Dialog, sheet and menu">
          <Row>
            <Dialog
              trigger={<Button>Open a dialog</Button>}
              title="Remove this recipe?"
              description="Its cooks stay. You can bring it back."
              actions={
                <>
                  <Close>
                    <Button>Keep it</Button>
                  </Close>
                  <Close>
                    <Button look="danger" onClick={() => setRemoved(true)}>
                      Remove
                    </Button>
                  </Close>
                </>
              }
            />
            <Sheet
              trigger={<Button>Open a sheet</Button>}
              title="Heavy cream"
              actions={
                <Close>
                  <Button look="main">Done</Button>
                </Close>
              }
            >
              <Select label="Show it in">
                <option>cups</option>
                <option>millilitres</option>
              </Select>
              <Checkbox>In stock</Checkbox>
              <Button
                onClick={() => {
                  setRemoved(true);
                  say("Cream removed", () => setRemoved(false));
                }}
              >
                Remove cream
              </Button>
            </Sheet>
            <Menu
              trigger={
                <Button look="bare" icon aria-label="More">
                  …
                </Button>
              }
            >
              <MenuItem>Edit</MenuItem>
              <MenuItem disabled>Print</MenuItem>
              <MenuItem onClick={() => setRemoved(true)}>Archive</MenuItem>
            </Menu>
          </Row>
          {removed && <p>Removed</p>}
        </Part>
        <Part name="Toast">
          <Row>
            <Button
              onClick={() => {
                setRemoved(true);
                say("Soup removed", () => setRemoved(false));
              }}
            >
              Remove with Undo
            </Button>
            <Button onClick={() => say("Saved")}>Say it is saved</Button>
            <Button
              onClick={() =>
                say("Counted", () => setUndone((times) => times + 1))
              }
            >
              Say what Undo does
            </Button>
          </Row>
          {undone > 0 && (
            <p>Undone {undone === 1 ? "1 time" : `${undone} times`}</p>
          )}
        </Part>
        <Part name="Level">
          <p>Flour, 250 g. This week needs 400 g</p>
          <Level
            label="Flour"
            words="250 g, 400 g needed"
            part={0.25}
            need={0.4}
          />
          <p>In a dense list, and marked as low: Milk, a little</p>
          <Level label="Milk" words="A little" part={0.25} low thin />
        </Part>
        <Part name="Empty state">
          <Empty title="No recipes yet">
            <p>Paste a link to get your first one.</p>
            <Button look="main">Add a recipe</Button>
          </Empty>
        </Part>
        <Part name="Loading state">
          <Loading words="Loading your recipes…" />
        </Part>
        <Part name="Error state">
          <Button
            className="justify-self-start"
            onClick={() => setFailed(true)}
          >
            Let it fail
          </Button>
          {failed && (
            <Failed
              title="Your recipes did not load"
              onRetry={() => setFailed(false)}
            >
              <p>Nothing is lost.</p>
            </Failed>
          )}
        </Part>
      </main>
      <Bar label="Cooking">
        <p className="font-semibold">Chickpea curry</p>
        <Button look="bar">Simmer 4:20</Button>
        <Button look="bar">Open</Button>
      </Bar>
    </div>
  );
}
