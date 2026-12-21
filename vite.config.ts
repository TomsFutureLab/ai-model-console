import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { thirdPartyApiPlugin } from './src/server';
export default defineConfig({plugins:[thirdPartyApiPlugin(),react()],server:{host:'127.0.0.1',port:5173,strictPort:true,fs:{deny:['**/config.json','**/discovered-models.json','**/output/**','**/*.tmp','**/.env*','**/*.{crt,pem}','**/.git/**']},watch:{ignored:['**/config.json','**/discovered-models.json','**/output/**']}}});
