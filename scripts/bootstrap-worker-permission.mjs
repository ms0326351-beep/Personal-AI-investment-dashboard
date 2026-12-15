// Internal IPC coordination only. This is never database WRITE authorization.
import { randomBytes } from 'node:crypto';
export function createExecutionPermissionGate(channel){
  let phase='PREPARING',requestId=null,resolvePermission,rejectPermission;
  const remove=()=>{channel.removeListener('message',onMessage);channel.removeListener('disconnect',onDisconnect);channel.removeListener('error',onDisconnect);};
  const invalidate=(disconnect=false)=>{
    phase='DENIED';rejectPermission?.(new Error());
    if(disconnect){try{if(channel.connected)channel.disconnect();}catch{}}
  };
  const onDisconnect=()=>invalidate();
  const onMessage=message=>{
    const valid=message!==null&&typeof message==='object'&&!Array.isArray(message)&&
      Object.keys(message).length===2&&Object.hasOwn(message,'type')&&Object.hasOwn(message,'requestId')&&
      message.type==='EXECUTION_ALLOWED'&&requestId!==null&&message.requestId===requestId;
    if(!valid||phase!=='WAITING'){invalidate(true);return;}
    phase='ALLOWED';resolvePermission();
  };
  channel.on('message',onMessage);channel.on('disconnect',onDisconnect);channel.on('error',onDisconnect);
  return {
    request(){
      if(phase!=='PREPARING'||!channel.connected)return Promise.reject(new Error());
      // Correlation nonce is not a credential or database UUID. An early/stale
      // permission cannot become valid merely by arriving after preparation.
      requestId=randomBytes(16).toString('hex');phase='WAITING';
      return new Promise((resolve,reject)=>{
        resolvePermission=resolve;rejectPermission=reject;
        try{channel.send({type:'EXECUTION_REQUEST',requestId},error=>{if(error)invalidate(true);});}catch{invalidate(true);}
      });
    },
    claim(){if(phase!=='ALLOWED'||!channel.connected)throw new Error();phase='CLAIMED';},
    dispose(){remove();phase='CLOSED';requestId=null;resolvePermission=undefined;rejectPermission=undefined;},
  };
}
