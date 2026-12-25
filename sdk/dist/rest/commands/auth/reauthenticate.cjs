const e=(e,t)=>()=>({path:`/auth/reauthenticate`,method:`POST`,body:JSON.stringify(t===void 0?{password:e}:{password:e,otp:t})});exports.reauthenticate=e;
//# sourceMappingURL=reauthenticate.cjs.map