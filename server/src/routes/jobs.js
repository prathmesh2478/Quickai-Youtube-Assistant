import express from 'express';
import { createJob, getJobStatus, listJobs } from '../controllers/jobs.js';
import { protect } from '../middlewares/auth.js';

const router = express.Router();

router.post('/',         protect, createJob);
router.get('/',          protect, listJobs);
router.get('/:jobId',    protect, getJobStatus);

export default router;
