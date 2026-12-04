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
  markConversationRead,
  matchContacts,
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
import {
  listAdminUsers,
  listRoomMessages,
  updateUserStatus
} from "../controllers/roleController";
import { authenticate, requireAdmin, requireChatAccess } from "../middleware/auth";
import { asyncHandler } from "../errors";

export const apiRouter = Router();

apiRouter.post("/auth/register", asyncHandler(register));
apiRouter.post("/auth/login", asyncHandler(login));
apiRouter.get("/auth/me", authenticate, asyncHandler(currentUser));

apiRouter.get("/admin/users", authenticate, requireAdmin, asyncHandler(listAdminUsers));
apiRouter.patch(
  "/admin/users/:id/status",
  authenticate,
  requireAdmin,
  asyncHandler(updateUserStatus)
);
apiRouter.get(
  "/messages",
  authenticate,
  requireChatAccess,
  asyncHandler(listRoomMessages)
);

apiRouter.get(
  "/messages/pending",
  authenticate,
  requireChatAccess,
  asyncHandler(getPendingMessages)
);
apiRouter.post(
  "/messages/ack",
  authenticate,
  requireChatAccess,
  asyncHandler(acknowledgePendingMessages)
);
apiRouter.post(
  "/messages",
  authenticate,
  requireChatAccess,
  asyncHandler(sendPendingMessage)
);

apiRouter.get("/users", authenticate, requireChatAccess, asyncHandler(listUsers));
apiRouter.post(
  "/contacts/match",
  authenticate,
  requireChatAccess,
  asyncHandler(matchContacts)
);
apiRouter.get("/conversations", authenticate, requireChatAccess, asyncHandler(listConversations));
apiRouter.post("/conversations", authenticate, requireChatAccess, asyncHandler(createConversation));
apiRouter.post(
  "/conversations/:conversationId/read",
  authenticate,
  requireChatAccess,
  asyncHandler(markConversationRead)
);
apiRouter.get(
  "/conversations/:conversationId/messages",
  authenticate,
  requireChatAccess,
  asyncHandler(listMessages)
);
apiRouter.post(
  "/conversations/:conversationId/messages",
  authenticate,
  requireChatAccess,
  asyncHandler(sendMessage)
);
apiRouter.post(
  "/conversations/:conversationId/messages/media",
  authenticate,
  requireChatAccess,
  mediaUpload,
  asyncHandler(sendMediaMessage)
);
apiRouter.get("/media/:mediaKey", authenticate, requireChatAccess, asyncHandler(readMedia));
