const express = require('express');
const { z } = require('zod');
const { verifyJwt, optionalJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { asyncHandler } = require('../../middleware/errorHandler');
const activityService = require('./activityService');

const router = express.Router();

router.get(
  '/',
  optionalJwt,
  asyncHandler(async (req, res) => {
    const activities = await activityService.listExploreActivities(req.user?.id || null, req.query);
    res.json({ success: true, activities });
  })
);

router.get(
  '/mine',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const mine = await activityService.listMyActivities(req.user.id);
    res.json({ success: true, ...mine });
  })
);

router.get(
  '/:activityId',
  optionalJwt,
  asyncHandler(async (req, res) => {
    const activity = await activityService.getActivityDetail(req.params.activityId, req.user?.id || null);
    res.json({ success: true, activity });
  })
);

router.post(
  '/',
  verifyJwt,
  validate({
    body: z.object({
      title: z.string().trim().min(2).max(160),
      subtitle: z.string().trim().max(255).optional(),
      sportCategory: z.string().trim().min(1).max(48).default('boxCricket'),
      skillLevel: z.enum(['Beginner', 'Intermediate', 'All Levels', 'Advanced']).default('All Levels'),
      totalPlayers: z.number().int().min(2).max(100).default(8),
      pricePerPerson: z.number().int().min(0).default(0),
      note: z.string().max(2000).optional().nullable(),
      equipment: z.string().max(255).optional(),
      venueId: z.string().max(36).optional().nullable(),
      venueName: z.string().max(160).optional().nullable(),
      venueLocation: z.string().max(255).optional().nullable(),
      venueConfirmed: z.boolean().optional(),
      city: z.string().max(80).optional(),
      latitude: z.number().min(-90).max(90).optional().nullable(),
      longitude: z.number().min(-180).max(180).optional().nullable(),
      startTimestampMs: z.number().int().positive(),
      durationMinutes: z.number().int().min(15).max(720).default(60),
      isInviteOnly: z.boolean().optional(),
      allowWaitlist: z.boolean().optional(),
      isPrivate: z.boolean().optional(),
      linkedBookingId: z.string().max(36).optional().nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const activity = await activityService.createActivity(req.user.id, req.body);
    res.status(201).json({ success: true, activity });
  })
);

router.patch(
  '/:activityId',
  verifyJwt,
  validate({
    body: z.object({
      title: z.string().trim().min(2).max(160).optional(),
      subtitle: z.string().trim().max(255).optional(),
      note: z.string().max(2000).optional().nullable(),
      equipment: z.string().max(255).optional(),
      venueId: z.string().max(36).optional().nullable(),
      venueName: z.string().max(160).optional().nullable(),
      venueLocation: z.string().max(255).optional().nullable(),
      venueConfirmed: z.boolean().optional(),
      pricePerPerson: z.number().int().min(0).optional(),
      totalPlayers: z.number().int().min(2).max(100).optional(),
      skillLevel: z.enum(['Beginner', 'Intermediate', 'All Levels', 'Advanced']).optional(),
      startTimestampMs: z.number().int().positive().optional(),
      durationMinutes: z.number().int().min(15).max(720).optional(),
      isInviteOnly: z.boolean().optional(),
      allowWaitlist: z.boolean().optional(),
      isPrivate: z.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const activity = await activityService.updateActivity(req.user.id, req.params.activityId, req.body);
    res.json({ success: true, activity });
  })
);

router.delete(
  '/:activityId',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const activity = await activityService.cancelActivity(req.user.id, req.params.activityId);
    res.json({ success: true, activity });
  })
);

router.post(
  '/:activityId/cancel',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const activity = await activityService.cancelActivity(req.user.id, req.params.activityId);
    res.json({ success: true, activity });
  })
);

router.post(
  '/:activityId/join',
  verifyJwt,
  validate({
    body: z.object({
      viaShareLink: z.boolean().optional(),
      optInWaitlist: z.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await activityService.joinActivity(req.user.id, req.params.activityId, req.body);
    res.json({ success: true, ...result });
  })
);

router.post(
  '/:activityId/request-join',
  verifyJwt,
  validate({
    body: z.object({
      viaShareLink: z.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await activityService.requestJoinActivity(req.user.id, req.params.activityId, req.body);
    res.json(result);
  })
);

router.post(
  '/:activityId/respond-request',
  verifyJwt,
  validate({
    body: z.object({
      targetUid: z.string().min(1),
      accept: z.boolean(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await activityService.respondToJoinRequest(req.user.id, req.params.activityId, req.body);
    res.json(result);
  })
);

router.post(
  '/:activityId/leave',
  verifyJwt,
  validate({
    body: z.object({
      targetUid: z.string().min(1).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await activityService.leaveActivity(req.user.id, req.params.activityId, req.body.targetUid);
    res.json(result);
  })
);

module.exports = router;
