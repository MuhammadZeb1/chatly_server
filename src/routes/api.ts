import { Router } from "express";
import {
  currentUser,
  login,
  register
} from "../controllers/authController";
import {
  createConversation,
  listConversations,
  listMessages,
  listUsers,
  mediaUpload,
  readMedia,
  sendMediaMessage,
  sendMessage
} from "../controllers/chatController";
import { authenticate } from "../middleware/auth";

export const apiRouter = Router();

apiRouter.post("/auth/register", register);
apiRouter.post("/auth/login", login);
apiRouter.get("/auth/me", authenticate, currentUser);

apiRouter.get("/users", authenticate, listUsers);
apiRouter.get("/conversations", authenticate, listConversations);
apiRouter.post("/conversations", authenticate, createConversation);
apiRouter.get("/conversations/:conversationId/messages", authenticate, listMessages);
apiRouter.post("/conversations/:conversationId/messages", authenticate, sendMessage);
apiRouter.post(
  "/conversations/:conversationId/messages/media",
  authenticate,
  mediaUpload,
  sendMediaMessage
);
apiRouter.get("/media/:mediaKey", authenticate, readMedia);
