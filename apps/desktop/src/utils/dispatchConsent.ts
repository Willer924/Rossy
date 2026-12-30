import type { DispatchGrant } from "../../../../packages/protocol/src/delivery.ts";

export interface ConsentRequest {
  nodeId?: string;
  artifactId?: string;
  targetNodeId?: string;
  dispatchId?: string;
  requestId?: string;
}
export interface ConsentPrompt extends ConsentRequest {
  accept: (grant: DispatchGrant) => void;
  cancel: (message: string) => void;
}
let show: ((value: ConsentPrompt) => void) | undefined;
export function subscribeConsent(callback: (value: ConsentPrompt) => void) {
  show = callback;
  return () => { if (show === callback) show = undefined; };
}

// All actions (including shortcuts and banners) use the same explicit consent step.
export function requestGrant(request: ConsentRequest): Promise<DispatchGrant> {
  return new Promise((resolve, reject) => {
    if (!show) { reject(new Error("授权窗口尚未就绪")); return; }
    show({ ...request, accept: resolve, cancel: message => reject(new Error(message)) });
  });
}
