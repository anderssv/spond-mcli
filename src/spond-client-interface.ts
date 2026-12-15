import { SpondComment, SpondEvent, SpondEventsQueryParams, SpondPost, SpondPostsQueryParams, SpondGroup, FileResource, SpondChat, SpondChatMessage } from './domain-types.js';

export interface ISpondClient {
  getEvents(params?: SpondEventsQueryParams): Promise<SpondEvent[]>;
  getEventById(eventId: string): Promise<SpondEvent | null>;
  getUpcomingEvents(maxResults?: number, addProfileInfo?: boolean): Promise<SpondEvent[]>;
  getEventsByGroup(groupName: string, maxResults?: number, filterParams?: Partial<SpondEventsQueryParams>): Promise<SpondEvent[]>;
  searchEvents(searchTerm: string, maxResults?: number): Promise<SpondEvent[]>;
  
  getPosts(params?: SpondPostsQueryParams): Promise<SpondPost[]>;
  getPostById(postId: string): Promise<SpondPost | null>;
  getPostsByGroup(groupName: string, maxResults?: number): Promise<SpondPost[]>;
  searchPosts(searchTerm: string, maxResults?: number): Promise<SpondPost[]>;
  
  getGroups(): Promise<SpondGroup[]>;
  
  sendEventResponse(eventId: string, memberId: string, accepted: boolean): Promise<void>;
  addEventComment(eventId: string, text: string): Promise<SpondComment>;
  
  fetchAttachmentToFile(url: string, filePath: string, groupId: string): Promise<string>;
  getGroupFiles(groupId: string): Promise<any>;
  fetchGroupFileToFile(fileUrl: string, filePath: string, groupId: string): Promise<string>;
  // Downloads and converts a PDF/DOCX resource to plain text for content
  // search. Returns null if the resource isn't a convertible type, or if
  // download/conversion fails for any reason (missing pdftotext/docx2txt,
  // corrupt file, etc.) — content search should skip it, not abort.
  extractFileText(resource: FileResource, groupId: string): Promise<string | null>;
  
  getCurrentUserProfileId(): Promise<string | undefined>;

  getChats(maxResults?: number): Promise<SpondChat[]>;
  getChatMessages(chatId: string, maxResults?: number): Promise<SpondChatMessage[]>;

  // Mark-as-read, as the web client does it: posts are marked "seen" in one
  // batch; a chat is marked read up to (and including) message msgNum.
  markPostsSeen(postIds: string[]): Promise<void>;
  markChatRead(chatId: string, msgNum: number): Promise<void>;
}