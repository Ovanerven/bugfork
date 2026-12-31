const answer = await fetch(process.argv[2] + "/report?at=2022-11-14T10:00:00Z&zone=Asia/Tokyo", { method: "GET" });
console.log("GET /report?at=2022-11-14T10:00:00Z&zone=Asia/Tokyo", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
