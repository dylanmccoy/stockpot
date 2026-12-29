# Design: showing that AI is at work

Type: prototype
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer)

## Question

What does a cook see, everywhere, while the app waits for AI, and where do diagrams get explained?

## What Dylan wrote

- “there should be some status whenever AI is used that visually shows whats going on if we're waiting”
- “how does diagram creation work?”

## Where AI is used today

| Use | While waiting | When it is off or fails |
| --- | --- | --- |
| Check of an import | **Nothing, on purpose** (U08A-A49). Doubts can appear later | **Nothing** |
| Diagram for a new recipe | Words, on the Diagram tab only | Words there. If AI is not set up: “This recipe has no diagram yet.” and no reason |
| “Make a diagram” | The same words, and “Stop waiting” | Words |
| Ranking foods for an ingredient | Words | Words. If AI was off from the start, the button is just missing |
| “Check of the wording” of an ingredient | Words, with terms of the queue | Words |
| Reading a photo | Good words, and Stop | Words |

- Only reading a web page has something that moves, the simmering pot. That is not AI.
- The server already reports waiting in line, sending, working, whether the worker runs, and why it failed.

**How a diagram is made** · Saving an import asks the local AI for one. When it is done, the recipe says “A diagram is ready to check”. The recipe changes only when someone accepts it. A recipe written by hand gets one only through “Make a diagram”.

## Decide in the session

1. One shared part for all of them? For example the pot, one line of words, and Stop.
2. Does the recipe page show it outside the Diagram tab, and does the recipe’s card?
3. Is the check of an import shown too? That replaces U08A-A49.
4. Do “in line” and “working” look different? Is there a time, such as “usually 2 minutes”?
5. What does the app say when AI is off: nothing, or “AI is off” with a way to see why?
6. Which sentence explains a diagram, and where does it stand?

## Must stay

- Everything can be done by hand while AI works or is off.
- Nothing moves for someone who asked for less motion.

## Done when

- A prototype shows waiting, working, done, failed and off on a phone, for a diagram and for an import.
- The questions have answers here, and the work is cut into platform tickets.
