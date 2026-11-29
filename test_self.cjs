const { spawn } = require("child_process");
const http = require("http");
const jwt = require("jsonwebtoken");
const SECRET = "fixmate_secure_jwt_secret_change_in_production_2026";

// Start server
const server = spawn("node", ["index.js"], { cwd: "C:\\projects\\FixMate_as 9\\fixmate-srv", stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", d => process.stdout.write("[SERVER] " + d));
server.stderr.on("data", d => process.stderr.write("[SERVER ERR] " + d));

function request(method, url, body, token) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = { hostname: urlObj.hostname, port: 8000, path: urlObj.pathname, method, headers: { "Content-Type": "application/json" } };
    if (token) options.headers["Authorization"] = "Bearer " + token;
    const req = http.request(options, (res) => { let data = ""; res.on("data", c => data += c); res.on("end", () => resolve({ status: res.statusCode, body: data })); });
    req.on("error", e => reject(new Error("Request failed: " + e.message)));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function waitForServer() {
  for (let i = 0; i < 30; i++) {
    try {
      await request("GET", "http://localhost:8000/");
      return true;
    } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  return false;
}

async function run() {
  const ok = await waitForServer();
  if (!ok) { console.log("Server failed to start"); server.kill(); process.exit(1); }
  console.log("Server is up");

  // Create a new requested booking as customer
  const customerToken = jwt.sign({ id: "c1", email: "testcustomer@test.com", role: "customer" }, SECRET, { expiresIn: "7d" });
  const createRes = await request("POST", "http://localhost:8000/booking", {
    serviceId: "testservice123",
    serviceTitle: "Test Service",
    customerEmail: "testcustomer@test.com",
    technicianEmail: "testtech@test.com",
    technicianName: "Test Tech",
    customerName: "Test Customer",
    status: "requested",
    paymentStatus: "unpaid"
  }, customerToken);
  console.log("Create booking:", createRes.status, createRes.body.substring(0, 150));
  const created = JSON.parse(createRes.body);
  const bookingId = created.insertedId;
  console.log("Booking ID:", bookingId);

  if (bookingId) {
    const techToken = jwt.sign({ id: "t1", email: "testtech@test.com", role: "technician" }, SECRET, { expiresIn: "7d" });
    const r1 = await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "accepted" }, techToken);
    console.log("Tech accept:", r1.status, r1.body.substring(0, 120));
    const r2 = await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "in-progress" }, techToken);
    console.log("Tech in-progress:", r2.status, r2.body.substring(0, 120));
    const r3 = await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "completed" }, techToken);
    console.log("Complete no amount:", r3.status, r3.body.substring(0, 120));
    await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "in-progress" }, techToken);
    const r4 = await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "completed", finalAmount: 0 }, techToken);
    console.log("Complete zero amount:", r4.status, r4.body.substring(0, 120));
    await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "in-progress" }, techToken);
    const r5 = await request("PATCH", "http://localhost:8000/booking-status/" + bookingId, { status: "completed", finalAmount: 150.00 }, techToken);
    console.log("Complete valid amount:", r5.status, r5.body.substring(0, 120));
    const r6 = await request("POST", "http://localhost:8000/create-checkout-session", { bookingId: bookingId }, customerToken);
    console.log("Customer checkout:", r6.status, r6.body.substring(0, 120));
    const wrongToken = jwt.sign({ id: "c2", email: "other@test.com", role: "customer" }, SECRET, { expiresIn: "7d" });
    const r7 = await request("POST", "http://localhost:8000/create-checkout-session", { bookingId: bookingId }, wrongToken);
    console.log("Wrong customer checkout:", r7.status, r7.body.substring(0, 120));
  }
  server.kill();
}
run().catch(e => { console.log("FATAL:", e); server.kill(); process.exit(1); });
