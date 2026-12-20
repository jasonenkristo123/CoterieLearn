import http from "node:http";
import { app } from "./app.js";
import { Server as SocketIOServer } from "socket.io";
import { env } from "./config/env.js";


const httpServer = http.createServer(app); 

export const io = new SocketIOServer(httpServer, {
    cors: {
        origin: env.WEB_ORIGIN,
        credentials: true
    }
});

io.on('connection', (socket) => {
    console.log(`[WS Connected] ${socket.id}`);
    socket.on('disconnect', () => {
        console.log(`[WS Disconnected] ${socket.id}`)
    });
});

httpServer.listen(env.CORE_PORT, () => {
    console.log(`Server is running on localhost:${env.CORE_PORT}`);
})