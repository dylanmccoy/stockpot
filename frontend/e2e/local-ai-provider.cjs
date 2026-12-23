// Controlled local Ollama response for signed-in integration tests.
const http = require("node:http");

const jobs = new Map();

http
  .createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/health") {
      res.end("{}");
    } else if (req.method === "GET" && req.url === "/api/status") {
      res.end(JSON.stringify({ cloud: { disabled: true } }));
    } else if (req.method === "GET" && req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{ name: "cook:local" }] }));
    } else if (req.method === "POST" && req.url === "/api/queue") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const payload = JSON.parse(body);
        if (
          payload.model !== "cook:local" ||
          !payload.prompt.includes("Soup")
        ) {
          res.writeHead(400).end("{}");
          return;
        }
        const job_id = require("node:crypto").randomUUID();
        jobs.set(job_id, { status: "paused" });
        res.end(JSON.stringify({ job_id, status: "queued" }));
      });
    } else if (req.method === "POST" && req.url === "/test/complete") {
      for (const key of jobs.keys())
        jobs.set(key, {
          status: "completed",
          response: JSON.stringify({
            recipe: {
              title: "Queued soup",
              ingredients: ["1 onion"],
              steps: ["Chop onion."],
            },
            uncertainties: [],
          }),
        });
      res.end("{}");
    } else if (req.url.startsWith("/api/queue/")) {
      const key = req.url.split("/")[3];
      if (req.method === "POST" && req.url.endsWith("/cancel")) {
        res.end(JSON.stringify({ cancelled: jobs.delete(key) }));
      } else if (req.method === "GET" && jobs.has(key)) {
        res.end(JSON.stringify(jobs.get(key)));
      } else {
        res.writeHead(404).end("{}");
      }
    } else if (req.method === "POST" && req.url === "/api/generate") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const request = JSON.parse(body);
        if (
          request.model !== "cook:local" ||
          !request.prompt.includes("Soup")
        ) {
          res.writeHead(400).end("{}");
          return;
        }
        res.end(
          JSON.stringify({
            response: JSON.stringify({
              recipe: {
                title: "Local soup",
                ingredients: ["1 onion"],
                steps: ["Chop onion."],
              },
              uncertainties: [
                {
                  kind: "quantity",
                  text: "onion",
                  question: "Confirm the onion amount.",
                },
              ],
            }),
          }),
        );
      });
    } else {
      res.writeHead(404).end("{}");
    }
  })
  .listen(Number(process.env.LOCAL_AI_PORT), "127.0.0.1");
