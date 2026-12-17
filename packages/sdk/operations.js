// Generated from the public typed contract. Run pnpm --filter @delulu/sdk generate.
const catalog = {
  "agencies.list": {
    "method": "GET",
    "path": "/v1/agencies",
    "pathParams": [],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencies.create": {
    "method": "POST",
    "path": "/v1/agencies",
    "pathParams": [],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencies.getBrand": {
    "method": "GET",
    "path": "/v1/agencies/{agencyId}/brand",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencies.patchBrand": {
    "method": "PATCH",
    "path": "/v1/agencies/{agencyId}/brand",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.list": {
    "method": "GET",
    "path": "/v1/agencies/{agencyId}/customers",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.create": {
    "method": "POST",
    "path": "/v1/agencies/{agencyId}/customers",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.access": {
    "method": "GET",
    "path": "/v1/agencies/{agencyId}/customer-access",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.updateAccess": {
    "method": "PATCH",
    "path": "/v1/agencies/{agencyId}/customer-access/{accessId}",
    "pathParams": [
      "agencyId",
      "accessId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.revokeAccess": {
    "method": "DELETE",
    "path": "/v1/agencies/{agencyId}/customer-access/{accessId}",
    "pathParams": [
      "agencyId",
      "accessId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.invitations": {
    "method": "GET",
    "path": "/v1/agencies/{agencyId}/customer-invitations",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.invite": {
    "method": "POST",
    "path": "/v1/agencies/{agencyId}/customer-invitations",
    "pathParams": [
      "agencyId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.revokeInvitation": {
    "method": "DELETE",
    "path": "/v1/agencies/{agencyId}/customer-invitations/{invitationId}",
    "pathParams": [
      "agencyId",
      "invitationId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "agencyCustomers.accept": {
    "method": "POST",
    "path": "/v1/agencies/customer-invitations/accept",
    "pathParams": [],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/articles",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "cursor"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.create": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/articles",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.save": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.publish": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}/publications",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.cancel": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}/publications/{publicationId}/cancel",
    "pathParams": [
      "workspaceId",
      "id",
      "publicationId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.retry": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}/publications/{publicationId}/retry",
    "pathParams": [
      "workspaceId",
      "id",
      "publicationId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "articles.reconcile": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/articles/{id}/publications/{publicationId}/reconcile",
    "pathParams": [
      "workspaceId",
      "id",
      "publicationId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/cms-connections",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.connectWordPress": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/wordpress",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.disconnect": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.beginWordPressCom": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/wordpress-com/authorize",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.completeWordPressCom": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/wordpress-com/complete",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.beginAuthorization": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/authorize/{provider}",
    "pathParams": [
      "workspaceId",
      "provider"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.completeAuthorization": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/complete/{provider}",
    "pathParams": [
      "workspaceId",
      "provider"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.destinationChoices": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/{id}/destination-choices",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [
      "collectionId",
      "wixTerms",
      "offset"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "cmsConnections.configureDestination": {
    "method": "PUT",
    "path": "/v1/workspaces/{workspaceId}/cms-connections/{id}/destination",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/channel-messages",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "cursor"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.create": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.save": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.send": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}/deliveries",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.edit": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}/edits",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.cancel": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}/deliveries/{deliveryId}/cancel",
    "pathParams": [
      "workspaceId",
      "id",
      "deliveryId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.retry": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}/deliveries/{deliveryId}/retry",
    "pathParams": [
      "workspaceId",
      "id",
      "deliveryId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelMessages.resolve": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-messages/{id}/deliveries/{deliveryId}/resolve",
    "pathParams": [
      "workspaceId",
      "id",
      "deliveryId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/channel-connections",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.connectTelegram": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/telegram",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.connectDiscord": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/discord",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.connectSlack": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/slack",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.disconnect": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.addDestination": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/{id}/destinations",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "channelDestinations.removeDestination": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/channel-connections/destinations/{destinationId}",
    "pathParams": [
      "workspaceId",
      "destinationId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "publicBrands.get": {
    "method": "GET",
    "path": "/v1/brands/{slug}",
    "pathParams": [
      "slug"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": false,
    "successResponses": {
      "200": "json"
    }
  },
  "workspaceBrands.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/brand",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/posts",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "limit",
      "offset",
      "status"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.create": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/posts",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.publishNow": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}/publish",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.bulkCreate": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/posts/bulk",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.update": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.remove": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.targets": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}/targets",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.updateTarget": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}/targets/{targetId}",
    "pathParams": [
      "workspaceId",
      "id",
      "targetId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "posts.retryTarget": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/posts/{id}/targets/{targetId}/retry",
    "pathParams": [
      "workspaceId",
      "id",
      "targetId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "reviews.queue": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/reviews",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "limit",
      "offset"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "reviews.getForPost": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/reviews/posts/{postId}",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "reviews.act": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/reviews/posts/{postId}",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "reviews.activity": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/reviews/posts/{postId}/activity",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "reviews.bulkAct": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/reviews/bulk",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/posts/{postId}/share",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.create": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/posts/{postId}/share",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.update": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/posts/{postId}/share",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.revoke": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/posts/{postId}/share",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.comments": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/posts/{postId}/share/comments",
    "pathParams": [
      "workspaceId",
      "postId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.view": {
    "method": "GET",
    "path": "/v1/shares/{token}",
    "pathParams": [
      "token"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "shareLinks.comment": {
    "method": "POST",
    "path": "/v1/shares/{token}/comments",
    "pathParams": [
      "token"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "publicShares.brand": {
    "method": "GET",
    "path": "/v1/public/shares/{token}/brand",
    "pathParams": [
      "token"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": false,
    "successResponses": {
      "200": "json"
    }
  },
  "publicShares.view": {
    "method": "GET",
    "path": "/v1/public/shares/{token}",
    "pathParams": [
      "token"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": false,
    "successResponses": {
      "200": "json"
    }
  },
  "publicShares.comment": {
    "method": "POST",
    "path": "/v1/public/shares/{token}/comments",
    "pathParams": [
      "token"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": false,
    "successResponses": {
      "200": "json"
    }
  },
  "media.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/media",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "limit",
      "offset"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "media.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/media/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "media.remove": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/media/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "media.uploads": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/media/uploads",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "media.import": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/media/imports",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "media.complete": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/media/complete",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [
      "limit",
      "offset",
      "authorizationId"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.remove": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.media": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/media",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [
      "kind",
      "limit",
      "after"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.blueskyPost": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/bluesky-post",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [
      "link"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.pinterestDestinations": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/pinterest-destinations",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [
      "boardId",
      "bookmark"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.youtubeCategories": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/youtube-categories",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [
      "regionCode"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.tiktokCreatorInfo": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/tiktok-creator-info",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.connectFarcaster": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/connections/farcaster",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.mint": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/connections/connect/{platform}",
    "pathParams": [
      "workspaceId",
      "platform"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "connections.confirmTransfer": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/connections/{id}/transfer",
    "pathParams": [
      "workspaceId",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "analytics.operational": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/analytics/operational",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "analytics.insights": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/analytics/connections/{connectionId}/insights",
    "pathParams": [
      "workspaceId",
      "connectionId"
    ],
    "queryParams": [
      "windowDays"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.list": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}",
    "pathParams": [
      "workspaceId",
      "platform",
      "category"
    ],
    "queryParams": [
      "limit",
      "offset"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.create": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}",
    "pathParams": [
      "workspaceId",
      "platform",
      "category"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.get": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}/{id}",
    "pathParams": [
      "workspaceId",
      "platform",
      "category",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.update": {
    "method": "PATCH",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}/{id}",
    "pathParams": [
      "workspaceId",
      "platform",
      "category",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.remove": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}/{id}",
    "pathParams": [
      "workspaceId",
      "platform",
      "category",
      "id"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.runs": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}/runs",
    "pathParams": [
      "workspaceId",
      "platform",
      "category"
    ],
    "queryParams": [
      "limit",
      "offset",
      "automationId"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "automations.inbox": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/automations/{platform}/{category}/inbox",
    "pathParams": [
      "workspaceId",
      "platform",
      "category"
    ],
    "queryParams": [
      "limit",
      "offset"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "workspaceWebhooks.events": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/webhooks/{eventType}/events",
    "pathParams": [
      "workspaceId",
      "eventType"
    ],
    "queryParams": [
      "cursor"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "workspaceWebhooks.attempts": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/webhooks/{eventType}/events/{eventId}/attempts",
    "pathParams": [
      "workspaceId",
      "eventType",
      "eventId"
    ],
    "queryParams": [
      "cursor"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "workspaceWebhooks.replay": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/webhooks/{eventType}/events/{eventId}/replay",
    "pathParams": [
      "workspaceId",
      "eventType",
      "eventId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "socialAdvertising.listAccounts": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/advertising/accounts",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "socialAdvertising.connectAccount": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/advertising/accounts",
    "pathParams": [
      "workspaceId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "socialAdvertising.disconnectAccount": {
    "method": "DELETE",
    "path": "/v1/workspaces/{workspaceId}/advertising/accounts/{accountId}",
    "pathParams": [
      "workspaceId",
      "accountId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "socialAdvertising.listCampaigns": {
    "method": "GET",
    "path": "/v1/workspaces/{workspaceId}/advertising/accounts/{accountId}/campaigns",
    "pathParams": [
      "workspaceId",
      "accountId"
    ],
    "queryParams": [
      "cursor"
    ],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  },
  "socialAdvertising.getReport": {
    "method": "POST",
    "path": "/v1/workspaces/{workspaceId}/advertising/accounts/{accountId}/reports",
    "pathParams": [
      "workspaceId",
      "accountId"
    ],
    "queryParams": [],
    "headerParams": [],
    "authenticated": true,
    "successResponses": {
      "200": "json"
    }
  }
};
for (const operation of Object.values(catalog)) {
  Object.freeze(operation.pathParams);
  Object.freeze(operation.queryParams);
  Object.freeze(operation.headerParams);
  Object.freeze(operation.successResponses);
  Object.freeze(operation);
}
export const operations = Object.freeze(catalog);
