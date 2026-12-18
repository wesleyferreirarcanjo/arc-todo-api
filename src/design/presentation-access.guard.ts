import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { ProjectDesignPresentationLink } from './design-presentation-link.entity';
import { DesignPresentationLinksService } from './design-presentation-links.service';

export interface PresentationRequest extends Request {
  presentationLink: ProjectDesignPresentationLink;
}

/** Anonymous slide reads (#arc-1069): a presentation access token for the `:token` link, re-checked against the row each request. */
@Injectable()
export class PresentationAccessGuard implements CanActivate {
  constructor(private readonly links: DesignPresentationLinksService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PresentationRequest>();
    req.presentationLink = await this.links.requireAccess(String(req.params.token ?? ''), req.headers.authorization);
    return true;
  }
}
