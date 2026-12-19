import express from 'express'
import { clinic } from './clinic.js'
const app = express()
app.use(clinic())
app.listen(3002,'127.0.0.1',()=>console.log('http://127.0.0.1:3002/doctor'))
