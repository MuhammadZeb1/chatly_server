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
import {
  acknowledgePendingMessages,
  getPendingMessages,
  sendPendingMessage
} from "../controllers/messageController";
import { authenticate } from "../middleware/auth";
import { asyncHandler } from "../errors";

export const apiRouter = Router();

apiRouter.post("/auth/register", asyncHandler(register));
apiRouter.post("/auth/login", asyncHandler(login));
apiRouter.get("/auth/me", authenticate, asyncHandler(currentUser));

apiRouter.get("/messages/pending", authenticate, asyncHandler(getPendingMessages));
apiRouter.post("/messages/ack", authenticate, asyncHandler(acknowledgePendingMessages));
apiRouter.post("/messages", authenticate, asyncHandler(sendPendingMessage));

apiRouter.get("/users", authenticate, asyncHandler(listUsers));
apiRouter.get("/conversations", authenticate, asyncHandler(listConversations));
apiRouter.post("/conversations", authenticate, asyncHandler(createConversation));
apiRouter.get(
  "/conversations/:conversationId/messages",
  authenticate,
  asyncHandler(listMessages)
);
apiRouter.post(
  "/conversations/:conversationId/messages",
  authenticate,
  asyncHandler(sendMessage)
);
apiRouter.post(
  "/conversations/:conversationId/messages/media",
  authenticate,
  mediaUpload,
  asyncHandler(sendMediaMessage)
);
apiRouter.get("/media/:mediaKey", authenticate, asyncHandler(readMedia));
