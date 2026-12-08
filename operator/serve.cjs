const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");

const host = "127.0.0.1";
const port = 8564;
const origin = `http://${host}:${port}`;
const ethersEntry = require.resolve("ethers", { paths: [__dirname, process.cwd()] });
const ethersBundle = resolve(dirname(ethersEntry), "..", "dist", "ethers.umd.min.js");

const routes = new Map([
  ["/", ["text/html; charset=utf-8", join(__dirname, "index.html")]],
  ["/style.css", ["text/css; charset=utf-8", join(__dirname, "style.css")]],
  ["/batches.js", ["text/javascript; charset=utf-8", join(__dirname, "batches.js")]],
  ["/app.js", ["text/javascript; charset=utf-8", join(__dirname, "app.js")]],
  ["/ethers.js", ["text/javascript; charset=utf-8", ethersBundle]],
].map(([url, [type, file]]) => [url, { type, body: readFileSync(file) }]));

const server = createServer((req, res) => {
  if (req.headers.host !== `${host}:${port}`) {
    res.writeHead(403).end();
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const asset = routes.get(req.url.split("?")[0]);
  if (!asset) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": asset.type,
    "Content-Length": asset.body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(req.method === "HEAD" ? undefined : asset.body);
});

server.on("error", error => {
  console.error(error.code === "EADDRINUSE"
    ? `Port ${port} is in use. If the operator page is already running, open ${origin}.`
    : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`Open ${origin} in the browser that has MetaMask. Keep this terminal open.`);
});
