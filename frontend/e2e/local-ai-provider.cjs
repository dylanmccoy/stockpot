// Controlled local Ollama response for signed-in integration tests.
const http = require("node:http");

http
  .createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/health") {
      res.end("{}");
    } else if (req.method === "GET" && req.url === "/api/status") {
      res.end(JSON.stringify({ cloud: { disabled: true } }));
    } else if (req.method === "GET" && req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{ name: "cook:local" }] }));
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
