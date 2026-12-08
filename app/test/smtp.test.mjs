import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { smtpSend, buildMime } from "../src/smtp.mjs";

// Fake SMTP server: records commands and the DATA payload.
function fakeServer({ authCode = 235 } = {}) {
  const seen = { cmds: [], data: "" };
  const srv = net.createServer((s) => {
    let buf = "", inData = false;
    s.write("220 fake ESMTP\r\n");
    s.on("data", (c) => {
      buf += c;
      if (inData) {
        const end = buf.indexOf("\r\n.\r\n"); if (end < 0) return;
        seen.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false; s.write("250 OK queued\r\n");
      }
      let i;
      while (!inData && (i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2); seen.cmds.push(line);
        if (line.startsWith("EHLO")) s.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) s.write(authCode === 235 ? "235 ok\r\n" : "535 5.7.8 Username and Password not accepted\r\n");
        else if (line === "DATA") { s.write("354 go\r\n"); inData = true; }
        else if (line === "QUIT") { s.write("221 bye\r\n"); s.end(); }
        else s.write("250 ok\r\n");
      }
    });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, seen, port: srv.address().port })));
}

test("smtpSend delivers a message with attachment", async () => {
  const { srv, seen, port } = await fakeServer();
  const r = await smtpSend({ from: "Kliva <k@example.com>", to: "rafael@example.com", subject: "Confirm your email — Kliva", text: "Hi\n.dot line", html: "<p>Hi</p>",
    attachments: [{ filename: "a.pdf", content: Buffer.from("%PDF") }] },
    { user: "k@example.com", pass: "abcd efgh ijkl mnop", port, connect: (o) => net.connect(o.port, "127.0.0.1") });
  srv.close();
  assert.equal(r.sent, true);
  assert.ok(seen.cmds.includes("MAIL FROM:<k@example.com>"));
  assert.ok(seen.cmds.includes("RCPT TO:<rafael@example.com>"));
  const auth = Buffer.from(seen.cmds.find((c) => c.startsWith("AUTH")).split(" ")[2], "base64").toString();
  assert.equal(auth, "\0k@example.com\0abcdefghijklmnop");
  assert.match(seen.data, /Subject: =\?UTF-8\?B\?/);
  assert.match(seen.data, /filename="a.pdf"/);
});

test("smtpSend rejects on bad password", async () => {
  const { srv, port } = await fakeServer({ authCode: 535 });
  await assert.rejects(smtpSend({ to: "x@example.com", subject: "s", text: "t" },
    { user: "k@example.com", pass: "bad", port, connect: (o) => net.connect(o.port, "127.0.0.1") }), /SMTP 535/);
  srv.close();
});

test("buildMime has text and html parts", () => {
  const m = buildMime({ from: "Kliva <k@example.com>", to: "a@b.c", subject: "Hi", text: "plain", html: "<b>x</b>" });
  assert.match(m, /multipart\/alternative/); assert.match(m, /text\/html/);
});
