/**
 * Mongoose Models Index
 *
 * This file exports all Mongoose models for easy importing throughout the application.
 *
 * Usage:
 * import { User, Link, Analytics, Domain, Plan, Payment } from './models';
 */

export { default as User, IUser, IUserDocument, IUserModel } from './user.model';
export { default as Link, ILink, ILinkDocument, ILinkModel, ILinkModeration, LinkFlagReason } from './link.model';
export { default as Analytics, IAnalytics, IAnalyticsDocument, IAnalyticsModel } from './analytics.model';
export { default as Domain, IDomain, IDomainDocument, IDomainModel } from './domain.model';
export { default as Plan, IPlan, IPlanDocument, IPlanModel } from './plan.model';
export { default as Payment, IPayment, IPaymentDocument, IPaymentModel } from './payment.model';
export { default as PaymentLog, IPaymentLog, IPaymentLogDocument } from './paymentLog.model';
export { default as Folder, IFolder, IFolderDocument, IFolderModel } from './folder.model';
export { default as LinkShare, ILinkShare, ILinkShareDocument, ILinkShareModel } from './linkShare.model';

// Admin-related models
export { default as AuditLog, IAuditLog, IAuditLogDocument, IAuditLogModel, AuditEventType, AuditTargetType } from './auditLog.model';
export { default as Ticket, ITicket, ITicketDocument, ITicketModel, TicketStatus, TicketPriority, TicketCategory } from './ticket.model';
export { default as SystemConfig, ISystemConfig, ISystemConfigDocument, ISystemConfigModel, ConfigValueType, ConfigCategory } from './systemConfig.model';
