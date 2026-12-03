const { app } = require("../dist/server");

module.exports = (req, res) => {
  const routedPath = req.query && req.query.__vercel_path;
  if (typeof routedPath === "string") {
    const requestUrl = new URL(req.url, "http://localhost");
    requestUrl.searchParams.delete("__vercel_path");
    req.url = `${routedPath}${requestUrl.search}`;
  }

  app(req, res);
};
