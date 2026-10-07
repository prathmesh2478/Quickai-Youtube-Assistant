import express from 'express';
import { getEvaluations, getEvaluationSummary } from '../controllers/evaluations.js';
import { protect } from '../middlewares/auth.js';

const router = express.Router();

router.get('/',         protect, getEvaluations);
router.get('/summary',  protect, getEvaluationSummary);

export default router;
