const express = require('express');
const { z } = require('zod');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { asyncHandler } = require('../../middleware/errorHandler');
const chatService = require('./chatService');

const router = express.Router();

router.get(
  '/rooms',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const rooms = await chatService.listUserChatRooms(req.user.id);
    res.json({ success: true, rooms });
  })
);

router.get(
  '/rooms/:roomId/messages',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const messages = await chatService.getRoomMessages(req.user.id, req.params.roomId, {
      before: req.query.before,
      limit: req.query.limit,
    });
    res.json({ success: true, messages });
  })
);

router.post(
  '/rooms/:roomId/messages',
  verifyJwt,
  validate({
    body: z.object({
      clientTempId: z.string().max(80).optional(),
      type: z.enum(['text', 'image', 'video', 'location', 'poll']).default('text'),
      text: z.string().max(4000).optional().default(''),
      mediaAssetId: z.string().max(36).optional().nullable(),
      mediaUrl: z.string().url().max(512).optional().nullable(),
      mediaMimeType: z.string().max(120).optional().nullable(),
      mediaName: z.string().max(255).optional().nullable(),
      location: z
        .object({
          latitude: z.number().min(-90).max(90),
          longitude: z.number().min(-180).max(180),
          name: z.string().max(160).optional().nullable(),
          address: z.string().max(255).optional().nullable(),
        })
        .optional()
        .nullable(),
      poll: z
        .object({
          question: z.string().trim().min(1).max(300),
          allowMultiple: z.boolean().default(false),
          options: z.array(z.string().trim().min(1).max(200)).min(2).max(10),
        })
        .optional()
        .nullable(),
      replyToMessageId: z.string().max(36).optional().nullable(),
      replyTo: z
        .object({
          messageId: z.string().min(1).max(36),
          senderId: z.string().max(36).optional().nullable(),
          senderName: z.string().max(120).optional().default('User'),
          text: z.string().max(1000).optional().default(''),
          type: z
            .enum(['text', 'image', 'video', 'location', 'poll', 'system'])
            .optional()
            .default('text'),
          mediaUrl: z.string().max(512).optional().nullable(),
        })
        .optional()
        .nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const message = await chatService.sendMessage(req.user.id, req.params.roomId, req.body);
    res.status(201).json({ success: true, message });
  })
);

router.post(
  '/rooms/:roomId/read',
  verifyJwt,
  validate({
    body: z.object({
      messageIds: z.array(z.string()).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const updates = await chatService.markRead(req.user.id, req.params.roomId, req.body.messageIds || []);
    res.json({ success: true, updates });
  })
);

router.post(
  '/polls/:messageId/vote',
  verifyJwt,
  validate({
    body: z.object({
      optionId: z.string().min(1).max(40),
    }),
  }),
  asyncHandler(async (req, res) => {
    const poll = await chatService.votePoll(req.user.id, req.params.messageId, req.body.optionId);
    res.json({ success: true, poll });
  })
);

module.exports = router;
