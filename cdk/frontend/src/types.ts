export interface Booking {
  bookingId: string;
  instanceType: string;
  deploymentPlanId: string;
  deploymentPlanName: string;
  /** Plan id as stored by the API. */
  deploymentPlan?: string;
  status: BookingStatus;
  endpoint?: string;
  whitelistIps: string[];
  createdAt: string;
  updatedAt: string;
  instanceId?: string;
  region?: string;
  az?: string;
  publicIp?: string;
  /** Region groups chosen at booking time; absent on bookings made before the field existed. */
  regionGroups?: RegionGroup[];
}

export type RegionGroup = 'us' | 'ap' | 'eu';

export const REGION_GROUP_LABELS: Record<RegionGroup, string> = {
  us: '美国 (us)',
  ap: '亚太 (ap)',
  eu: '欧洲 (eu)',
};

/** "us, ap" style label; bookings without the field polled the us regions. */
export function formatRegionGroups(groups?: RegionGroup[]): string {
  return (groups && groups.length ? groups : ['us']).join(', ');
}

export type BookingStatus =
  | 'pending'
  | 'polling'
  | 'launching'
  | 'deploying'
  | 'ready'
  | 'failed'
  | 'terminated';

export interface DeploymentPlan {
  id: string;
  name: string;
  instanceType: string;
  description: string;
  source?: 'builtin' | 'user';
  modelName?: string;
  composeFile?: string;
}

export interface CreateDeploymentPlanRequest {
  name: string;
  instanceType: string;
  composeContent: string;
  modelName?: string;
  description?: string;
  recipe?: string;
  overwrite?: boolean;
}

export interface NotificationConfig {
  feishuWebhook?: string;
}

export interface ConflictResponse {
  error: string;
  message: string;
  conflicting: Booking[];
}

export interface StatusResponse {
  deploymentPlans: DeploymentPlan[];
  runningInstances: Booking[];
}
