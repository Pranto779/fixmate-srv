const http = require("http");
const jwt = require("jsonwebtoken");
const SECRET = "fixmate_secure_jwt_secret_change_in_production_2026";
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
async function run() {
  const adminToken = jwt.sign({ id: "a1", email: "admin@test.com", role: "admin" }, SECRET, { expiresIn: "7d" });
  const allBookings = await request("GET", "http://localhost:8000/booking", null, adminToken);
  const bookings = JSON.parse(allBookings.body);
  console.log("Total bookings:", bookings.length);
  bookings.forEach((b, i) => console.log("  [" + i + "] _id:" + b._id + " status:" + b.status + " cust:" + b.customerEmail + " tech:" + b.technicianEmail));
}
run().catch(e => console.log("FATAL:", e));
