const http = require("http");
const jwt = require("jsonwebtoken");

const SECRET = "fixmate_secure_jwt_secret_change_in_production_2026";

function request(method, url, body, token) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || 8000,
      path: urlObj.pathname,
      method: method,
      headers: { "Content-Type": "application/json" },
    };
    if (token) options.headers["Authorization"] = "Bearer " + token;
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", (e) => reject(new Error("Request failed: " + e.message)));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function run() {
  const adminToken = jwt.sign({ id: "a1", email: "admin@test.com", role: "admin" }, SECRET, { expiresIn: "7d" });
  const allBookings = await request("GET", "http://localhost:8000/booking", null, adminToken);
  const bookings = JSON.parse(allBookings.body);
  
  // Find a requested booking
  const requested = bookings.find(x => x.status === "requested");
  if (requested) {
    console.log("Found requested booking:", requested._id, requested.customerEmail, requested.technicianEmail);
    
    // Tech accepts the booking
    const techToken = jwt.sign({ id: "t1", email: requested.technicianEmail, role: "technician" }, SECRET, { expiresIn: "7d" });
    const r1 = await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "accepted" }, techToken);
    console.log("Tech accept requested:", r1.status, r1.body.substring(0, 120));
    
    // Tech moves to in-progress
    const r2 = await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "in-progress" }, techToken);
    console.log("Tech in-progress:", r2.status, r2.body.substring(0, 120));
    
    // Tech completes with finalAmount > 0
    const r3 = await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "completed", finalAmount: 99.99 }, techToken);
    console.log("Tech complete with amount:", r3.status, r3.body.substring(0, 120));
    
    // Tech completes without finalAmount -> should fail
    // First reset to in-progress
    await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "in-progress" }, techToken);
    const r4 = await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "completed" }, techToken);
    console.log("Tech complete without amount:", r4.status, r4.body.substring(0, 120));
    
    // Tech completes with finalAmount <= 0
    await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "in-progress" }, techToken);
    const r5 = await request("PATCH", "http://localhost:8000/booking-status/" + requested._id, { status: "completed", finalAmount: 0 }, techToken);
    console.log("Tech complete with zero amount:", r5.status, r5.body.substring(0, 120));
  }
  
  // Find a requested booking for customer cancel
  const requested2 = bookings.find(x => x.status === "requested");
  if (requested2) {
    const customerToken = jwt.sign({ id: "c1", email: requested2.customerEmail, role: "customer" }, SECRET, { expiresIn: "7d" });
    const r6 = await request("DELETE", "http://localhost:8000/bookingDelete/" + requested2._id, null, customerToken);
    console.log("Customer cancel requested booking:", r6.status, r6.body.substring(0, 120));
  }
  
  // Test: Technician trying to update another technician's service
  const techToken2 = jwt.sign({ id: "t2", email: "othertech@test.com", role: "technician" }, SECRET, { expiresIn: "7d" });
  // Get all services to find one
  const allServices = await request("GET", "http://localhost:8000/services");
  const services = JSON.parse(allServices.body);
  if (services.length > 0) {
    const s = services[0];
    const r7 = await request("PATCH", "http://localhost:8000/service/" + s._id, { title: "hacked" }, techToken2);
    console.log("Tech update another's service:", r7.status, r7.body.substring(0, 120));
  }
}

run().catch(e => console.log("FATAL:", e));
