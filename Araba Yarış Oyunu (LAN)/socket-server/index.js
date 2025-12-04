import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);

// CORS AYARI - NETLIFY İÇİN KRİTİK!
const io = new Server(server, {
  cors: {
    origin: [
      "https://kral-yaris.netlify.app",
      "https://*.netlify.app",
      "http://localhost:3000",
      "http://localhost:8888"
    ],
    methods: ["GET", "POST"],
    credentials: true
  },
  pingTimeout: 60000,
  pingInterval: 25000,
  transports: ['websocket', 'polling']
});

app.use(cors());
app.use(express.json());

const rooms = new Map();
const PLAYER_LIMIT = 8; // Online için 8 kişi

// Fizik Sabitleri
const PHYSICS = {
  maxSpeed: 90,
  engineForce: 5000,
  nitroForce: 10000,
  nitroDuration: 2000,
  maxSteer: 0.5
};

// Oda Kodu Üret
function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

io.on('connection', (socket) => {
  console.log('🔌 Yeni bağlantı:', socket.id);

  // Oda Oluştur
  socket.on('create-room', (playerName) => {
    const roomCode = generateRoomCode();
    rooms.set(roomCode, {
      players: new Map(),
      gameState: 'waiting',
      countdown: null,
      startTime: null,
      laps: 3,
      physics: PHYSICS,
      host: socket.id
    });
    
    socket.join(roomCode);
    socket.roomCode = roomCode;
    
    const playerId = socket.id;
    const carIndex = 0;
    const color = Math.floor(Math.random() * 0xFFFFFF);
    
    rooms.get(roomCode).players.set(playerId, {
      id: playerId,
      name: playerName || 'Sürücü',
      carIndex,
      color,
      position: [0, 0.5, 0],
      rotation: [0, 0, 0, 1],
      lap: 0,
      progress: 0,
      finished: false,
      finishedTime: null,
      nitroCount: 3,
      isNitroActive: false,
      nitroEndTime: 0,
      lastNitroTime: 0,
      input: { forward: false, backward: false, left: false, right: false, brake: false, nitro: false }
    });
    
    socket.emit('room-created', { roomCode, playerId, carIndex, color, isHost: true });
    console.log(`🏠 Oda oluşturuldu: ${roomCode} - Host: ${playerName}`);
  });

  // Odaya Katıl
  socket.on('join-room', (roomCode, playerName) => {
    const room = rooms.get(roomCode);
    if (!room) {
      socket.emit('error', 'Oda bulunamadı!');
      return;
    }
    if (room.players.size >= PLAYER_LIMIT) {
      socket.emit('error', 'Oda dolu! (Max 8 kişi)');
      return;
    }
    if (room.gameState !== 'waiting') {
      socket.emit('error', 'Yarış başladı!');
      return;
    }
    
    socket.join(roomCode);
    socket.roomCode = roomCode;
    
    const playerId = socket.id;
    const carIndex = room.players.size;
    const color = Math.floor(Math.random() * 0xFFFFFF);
    
    room.players.set(playerId, {
      id: playerId,
      name: playerName || `Sürücü ${carIndex + 1}`,
      carIndex,
      color,
      position: [0, 0.5, carIndex * 2],
      rotation: [0, 0, 0, 1],
      lap: 0,
      progress: 0,
      finished: false,
      finishedTime: null,
      nitroCount: 3,
      isNitroActive: false,
      nitroEndTime: 0,
      lastNitroTime: 0,
      input: { forward: false, backward: false, left: false, right: false, brake: false, nitro: false }
    });
    
    const players = Array.from(room.players.values()).map(p => ({
      id: p.id,
      name: p.name,
      carIndex: p.carIndex,
      color: p.color
    }));
    
    socket.emit('joined-room', {
      roomCode,
      playerId,
      carIndex,
      color,
      players,
      physics: PHYSICS,
      isHost: room.host === socket.id
    });
    
    socket.to(roomCode).emit('player-joined', players);
    io.to(roomCode).emit('room-update', {
      playerCount: room.players.size,
      players: players
    });
    
    console.log(`🚗 ${playerName} odaya katıldı: ${roomCode}`);
  });

  // Yarışı Başlat (HERKES başlatabilir - online için)
  socket.on('start-race', () => {
    const roomCode = socket.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.players.size < 1) return;
    
    room.gameState = 'countdown';
    room.countdown = 5;
    
    // Pozisyonları sıfırla
    let index = 0;
    for (const player of room.players.values()) {
      player.position = [0, 0.5, index * 3];
      player.rotation = [0, 0, 0, 1];
      player.lap = 0;
      player.progress = 0;
      player.finished = false;
      player.finishedTime = null;
      player.nitroCount = 3;
      player.isNitroActive = false;
      player.nitroEndTime = 0;
      index++;
    }
    
    // Countdown
    const countdownInterval = setInterval(() => {
      room.countdown--;
      
      if (room.countdown > 0) {
        io.to(roomCode).emit('countdown', room.countdown);
      } else if (room.countdown === 0) {
        io.to(roomCode).emit('countdown', 'GO!');
        room.gameState = 'racing';
        room.startTime = Date.now();
        clearInterval(countdownInterval);
        
        setTimeout(() => {
          io.to(roomCode).emit('race-started');
        }, 1000);
      }
    }, 1000);
    
    io.to(roomCode).emit('race-starting');
  });

  // Oyuncu Girişi
  socket.on('player-input', (input) => {
    const roomCode = socket.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.gameState !== 'racing') return;
    
    const player = room.players.get(socket.id);
    if (!player) return;
    
    // Nitro Anti-Spam (3 saniye bekle)
    if (input.nitro && !player.isNitroActive && player.nitroCount > 0) {
      const now = Date.now();
      if (now - player.lastNitroTime < 3000) {
        return; // Spam engelle
      }
      player.isNitroActive = true;
      player.nitroCount--;
      player.nitroEndTime = now + PHYSICS.nitroDuration;
      player.lastNitroTime = now;
      
      io.to(roomCode).emit('nitro-used', {
        playerId: socket.id,
        playerName: player.name,
        nitroCount: player.nitroCount
      });
    }
    
    player.input = input;
    
    // Nitro süresi kontrol
    if (player.isNitroActive && Date.now() > player.nitroEndTime) {
      player.isNitroActive = false;
    }
  });

  // Pozisyon Güncelleme
  socket.on('update-position', (data) => {
    const roomCode = socket.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.gameState !== 'racing') return;
    
    const player = room.players.get(socket.id);
    if (!player || player.finished) return;
    
    // Hız Hack Kontrolü
    const speed = Math.sqrt(data.velocity[0]**2 + data.velocity[1]**2 + data.velocity[2]**2) * 3.6;
    if (speed > PHYSICS.maxSpeed * 1.5 && !player.isNitroActive) {
      socket.emit('cheat-warning', 'Hile tespit edildi! Hız sıfırlandı.');
      data.velocity = [0, 0, 0];
    }
    
    player.position = data.position;
    player.rotation = data.rotation;
    player.lap = data.lap || 0;
    player.progress = data.progress || 0;
    
    // Tur tamamlama
    if (data.lap >= room.laps && !player.finished) {
      player.finished = true;
      player.finishedTime = Date.now() - (room.startTime || Date.now());
      
      const finishedPlayers = Array.from(room.players.values())
        .filter(p => p.finished)
        .sort((a, b) => a.finishedTime - b.finishedTime);
      
      const position = finishedPlayers.findIndex(p => p.id === socket.id) + 1;
      
      io.to(roomCode).emit('player-finished', {
        playerId: socket.id,
        playerName: player.name,
        time: player.finishedTime,
        position: position,
        totalPlayers: room.players.size
      });
    }
    
    // Diğer oyunculara gönder
    socket.to(roomCode).emit('player-update', {
      playerId: socket.id,
      position: data.position,
      rotation: data.rotation,
      lap: player.lap,
      progress: player.progress,
      isNitroActive: player.isNitroActive,
      nitroCount: player.nitroCount
    });
    
    // Leaderboard güncelle
    const playersArray = Array.from(room.players.values())
      .map(p => ({
        id: p.id,
        name: p.name,
        lap: p.lap,
        progress: p.progress,
        finished: p.finished,
        finishedTime: p.finishedTime
      }))
      .sort((a, b) => {
        if (a.finished && b.finished) return a.finishedTime - b.finishedTime;
        if (a.finished) return -1;
        if (b.finished) return 1;
        if (a.lap !== b.lap) return b.lap - a.lap;
        return b.progress - a.progress;
      });
    
    io.to(roomCode).emit('leaderboard-update', playersArray);
  });

  // Chat mesajı
  socket.on('chat-message', (message) => {
    const roomCode = socket.roomCode;
    const room = rooms.get(roomCode);
    if (!room) return;
    
    const player = room.players.get(socket.id);
    if (!player || message.length > 100) return;
    
    io.to(roomCode).emit('chat-message', {
      playerId: socket.id,
      playerName: player.name,
      message: message.trim(),
      timestamp: Date.now()
    });
  });

  // Ping kontrolü
  socket.on('ping', (callback) => {
    if (typeof callback === 'function') {
      callback();
    }
  });

  // Bağlantı kesildi
  socket.on('disconnect', () => {
    console.log('❌ Bağlantı kesildi:', socket.id);
    
    const roomCode = socket.roomCode;
    if (!roomCode) return;
    
    const room = rooms.get(roomCode);
    if (!room) return;
    
    const playerName = room.players.get(socket.id)?.name || 'Bir oyuncu';
    room.players.delete(socket.id);
    
    if (room.players.size === 0) {
      rooms.delete(roomCode);
      console.log(`🗑️ Oda silindi: ${roomCode}`);
    } else {
      const players = Array.from(room.players.values()).map(p => ({
        id: p.id,
        name: p.name,
        carIndex: p.carIndex
      }));
      
      // Yeni host seç
      if (room.host === socket.id) {
        const newHost = Array.from(room.players.values())[0];
        room.host = newHost?.id;
      }
      
      io.to(roomCode).emit('player-left', {
        playerId: socket.id,
        playerName: playerName,
        players: players,
        newHost: room.host
      });
      
      io.to(roomCode).emit('room-update', {
        playerCount: room.players.size,
        players: players
      });
    }
  });
});

// 5 dakika boş oda temizleme
setInterval(() => {
  const now = Date.now();
  for (const [roomCode, room] of rooms.entries()) {
    if (room.players.size === 0) {
      rooms.delete(roomCode);
      console.log(`🧹 Boş oda temizlendi: ${roomCode}`);
    }
  }
}, 5 * 60 * 1000);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    rooms: rooms.size,
    timestamp: Date.now()
  });
});

// Render için root endpoint
app.get('/', (req, res) => {
  res.json({
    name: 'KralYarış Socket Server',
    version: '1.0.0',
    status: 'running',
    rooms: rooms.size
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Socket server ${PORT} portunda çalışıyor`);
  console.log(`🌐 Health check: http://localhost:${PORT}/health`);
});