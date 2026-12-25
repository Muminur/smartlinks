import mongoose, { Schema, Document, Model, Types } from 'mongoose';

export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export const TICKET_CATEGORIES = [
  'technical',
  'billing',
  'account',
  'abuse',
  'feature_request',
  'other',
] as const;

export const MAX_TICKET_SUBJECT_LENGTH = 200;
export const MAX_TICKET_RESPONSES = 200;
export const MAX_TICKET_MESSAGE_LENGTH = 5000;

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

// A single reply on a ticket
export interface ITicketResponse {
  message: string;
  respondedBy: Types.ObjectId;
  isAdmin: boolean;
  createdAt: Date;
}

// Ticket interface - represents a support ticket document in MongoDB
export interface ITicket {
  userId: Types.ObjectId;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: TicketCategory;
  assignedTo?: Types.ObjectId;
  responses: ITicketResponse[];
  resolvedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

// Ticket document interface
export interface ITicketDocument extends ITicket, Document<Types.ObjectId> {}

// Ticket model interface
export type ITicketModel = Model<ITicketDocument>;

const TicketResponseSchema = new Schema<ITicketResponse>(
  {
    message: {
      type: String,
      required: [true, 'Response message is required'],
      trim: true,
      maxlength: [
        MAX_TICKET_MESSAGE_LENGTH,
        `Response cannot exceed ${MAX_TICKET_MESSAGE_LENGTH} characters`,
      ],
    },
    respondedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Responder is required'],
    },
    isAdmin: {
      type: Boolean,
      default: false,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

// Ticket schema definition
const TicketSchema = new Schema<ITicketDocument, ITicketModel>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
      maxlength: [
        MAX_TICKET_SUBJECT_LENGTH,
        `Subject cannot exceed ${MAX_TICKET_SUBJECT_LENGTH} characters`,
      ],
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
      maxlength: [
        MAX_TICKET_MESSAGE_LENGTH,
        `Description cannot exceed ${MAX_TICKET_MESSAGE_LENGTH} characters`,
      ],
    },
    status: {
      type: String,
      enum: {
        values: [...TICKET_STATUSES],
        message: `Status must be one of: ${TICKET_STATUSES.join(', ')}`,
      },
      default: 'open',
    },
    priority: {
      type: String,
      enum: {
        values: [...TICKET_PRIORITIES],
        message: `Priority must be one of: ${TICKET_PRIORITIES.join(', ')}`,
      },
      default: 'medium',
    },
    category: {
      type: String,
      enum: {
        values: [...TICKET_CATEGORIES],
        message: `Category must be one of: ${TICKET_CATEGORIES.join(', ')}`,
      },
      default: 'other',
    },
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    responses: {
      type: [TicketResponseSchema],
      default: [],
      validate: {
        validator: (responses: ITicketResponse[]) => responses.length <= MAX_TICKET_RESPONSES,
        message: `A ticket cannot have more than ${MAX_TICKET_RESPONSES} responses`,
      },
    },
    resolvedAt: {
      type: Date,
    },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
    collection: 'tickets',
  }
);

// Indexes
TicketSchema.index({ createdAt: -1 });
TicketSchema.index({ status: 1, createdAt: -1 });
TicketSchema.index({ priority: 1, createdAt: -1 });
TicketSchema.index({ userId: 1, createdAt: -1 });
TicketSchema.index({ assignedTo: 1, createdAt: -1 });

// Create and export the Ticket model
const Ticket = mongoose.model<ITicketDocument, ITicketModel>('Ticket', TicketSchema);

export default Ticket;
